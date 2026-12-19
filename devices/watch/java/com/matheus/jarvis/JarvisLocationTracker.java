package com.matheus.jarvis;

import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.concurrent.CountDownLatch;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public class JarvisLocationTracker {
    private static final String BASE_URL = "https://163.176.111.18";
    // Prioridade máxima para GPS tempo real (funciona 100% no 4G/5G mesmo com Wi-Fi desligado)
    private static final long GPS_MIN_TIME_MS = 8_000L;
    private static final float GPS_MIN_DIST_M = 8f;
    private static final long NET_MIN_TIME_MS = 12_000L;
    private static final float NET_MIN_DIST_M = 15f;
    private static final long HEARTBEAT_SEC = 60L;

    private static ScheduledExecutorService scheduler;
    private static LocationListener gpsListener;
    private static LocationListener netListener;
    private static ConnectivityManager.NetworkCallback netCallback;
    private static volatile boolean started = false;
    private static volatile long lastPostTs = 0L;
    private static volatile Location lastSentLoc = null;

    public static synchronized void startPeriodic(Context ctx) {
        if (started || ctx == null) return;
        Context app = ctx.getApplicationContext();
        started = true;

        Handler main = new Handler(Looper.getMainLooper());
        main.post(() -> registerRealtimeListeners(app));

        // Heartbeat leve (60s) para manter presença e bateria atualizadas mesmo parado
        scheduler = Executors.newSingleThreadScheduledExecutor();
        scheduler.scheduleAtFixedRate(() -> {
            try {
                new Thread(() -> syncSensorsIfEnabled(app, false)).start();
                if (System.currentTimeMillis() - lastPostTs >= 55_000L) {
                    fetchAndSendNow(app, null);
                }
            } catch (Exception ignored) {}
        }, 5, HEARTBEAT_SEC, TimeUnit.SECONDS);
    }

    private static boolean shouldSendLocation(Location loc) {
        if (loc == null) return false;
        long now = System.currentTimeMillis();
        long elapsed = now - lastPostTs;

        // Nunca descarta primeira leitura
        if (lastSentLoc == null) return true;

        // Se a leitura atual for de rede (torre/Wi-Fi) imprecisa logo após um GPS recente (< 25s), ignora para não gerar salto falso
        boolean isGps = LocationManager.GPS_PROVIDER.equals(loc.getProvider());
        boolean lastWasGps = LocationManager.GPS_PROVIDER.equals(lastSentLoc.getProvider());
        if (!isGps && lastWasGps && elapsed < 25_000L && loc.getAccuracy() > 50f) {
            return false;
        }

        float movedMeters = lastSentLoc.distanceTo(loc);
        // Movimento real >= 8m dispara em no mínimo 6s (mesmo sem Wi-Fi)
        if (movedMeters >= 8f && elapsed >= 6_000L) return true;
        // GPS de alta precisão em velocidade (carro/moto/caminhada)
        if (isGps && loc.hasSpeed() && loc.getSpeed() >= 1.2f && elapsed >= 6_000L) return true;
        // Atualização de manutenção
        return elapsed >= 55_000L;
    }

    private static void registerRealtimeListeners(Context app) {
        try {
            if (hasLocationPermission(app)) {
                LocationManager lm = (LocationManager) app.getSystemService(Context.LOCATION_SERVICE);
                if (lm != null) {
                    // 1. PRIORIDADE: GPS Satélite (independente de Wi-Fi)
                    gpsListener = new LocationListener() {
                        @Override public void onLocationChanged(Location loc) {
                            if (shouldSendLocation(loc)) postLocation(app, loc, null);
                        }
                        @Override public void onStatusChanged(String p, int s, Bundle b) {}
                        @Override public void onProviderEnabled(String p) {}
                        @Override public void onProviderDisabled(String p) {}
                    };
                    if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                        lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, GPS_MIN_TIME_MS, GPS_MIN_DIST_M, gpsListener, Looper.getMainLooper());
                    }

                    // 2. APOIO: Torres 4G/5G + Rede (indoor quando GPS demora a travar satélite)
                    netListener = new LocationListener() {
                        @Override public void onLocationChanged(Location loc) {
                            if (shouldSendLocation(loc)) postLocation(app, loc, null);
                        }
                        @Override public void onStatusChanged(String p, int s, Bundle b) {}
                        @Override public void onProviderEnabled(String p) {}
                        @Override public void onProviderDisabled(String p) {}
                    };
                    if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                        lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, NET_MIN_TIME_MS, NET_MIN_DIST_M, netListener, Looper.getMainLooper());
                    }
                }
            }
        } catch (Exception ignored) {}

        // 3. SECUNDÁRIO: Troca de rede (caso Wi-Fi conecte/desconecte, reforça leitura GPS imediata)
        try {
            ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                netCallback = new ConnectivityManager.NetworkCallback() {
                    @Override public void onAvailable(Network network) {
                        if (System.currentTimeMillis() - lastPostTs >= 6_000L) fetchAndSendNow(app, null);
                    }
                    @Override public void onLost(Network network) {
                        if (System.currentTimeMillis() - lastPostTs >= 6_000L) fetchAndSendNow(app, null);
                    }
                };
                cm.registerDefaultNetworkCallback(netCallback);
            }
        } catch (Exception ignored) {}
    }

    public static synchronized void stopPeriodic() {
        started = false;
        if (scheduler != null) {
            try { scheduler.shutdownNow(); } catch (Exception ignored) {}
            scheduler = null;
        }
        gpsListener = null;
        netListener = null;
        netCallback = null;
    }

    public static boolean hasLocationPermission(Context ctx) {
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    public static void fetchAndSendNow(Context ctx, String requestId) {
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();
        if (!hasLocationPermission(app)) return;

        try {
            LocationManager lm = (LocationManager) app.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return;

            Location bestCached = getBestLastKnown(lm);
            boolean isOnDemand = requestId != null && !requestId.isEmpty();
            boolean needsFresh = isOnDemand
                || bestCached == null
                || (System.currentTimeMillis() - bestCached.getTime() > 20_000L);

            if (!needsFresh && bestCached != null) {
                postLocation(app, bestCached, requestId);
                return;
            }

            String provider = lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                ? LocationManager.GPS_PROVIDER
                : (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) ? LocationManager.NETWORK_PROVIDER : null);

            if (provider == null) {
                if (bestCached != null) postLocation(app, bestCached, requestId);
                return;
            }

            Handler main = new Handler(Looper.getMainLooper());
            main.post(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        final boolean[] responded = {false};
                        main.postDelayed(() -> {
                            if (!responded[0] && bestCached != null) {
                                responded[0] = true;
                                postLocation(app, bestCached, requestId);
                            }
                        }, 3000L);
                        lm.getCurrentLocation(provider, null, app.getMainExecutor(), loc -> {
                            if (responded[0]) return;
                            responded[0] = true;
                            Location chosen = (loc != null) ? loc : bestCached;
                            if (chosen != null) postLocation(app, chosen, requestId);
                        });
                    } else {
                        final boolean[] responded = {false};
                        LocationListener listener = new LocationListener() {
                            @Override public void onLocationChanged(Location loc) {
                                if (responded[0]) return;
                                responded[0] = true;
                                try { lm.removeUpdates(this); } catch (Exception ignored) {}
                                if (loc != null) postLocation(app, loc, requestId);
                            }
                            @Override public void onStatusChanged(String p, int s, Bundle b) {}
                            @Override public void onProviderEnabled(String p) {}
                            @Override public void onProviderDisabled(String p) {}
                        };
                        lm.requestSingleUpdate(provider, listener, Looper.getMainLooper());
                        main.postDelayed(() -> {
                            if (!responded[0]) {
                                responded[0] = true;
                                try { lm.removeUpdates(listener); } catch (Exception ignored) {}
                                if (bestCached != null) postLocation(app, bestCached, requestId);
                            }
                        }, 3000L);
                    }
                } catch (Exception e) {
                    if (bestCached != null) postLocation(app, bestCached, requestId);
                }
            });
        } catch (Exception ignored) {}
    }

    private static Location getBestLastKnown(LocationManager lm) {
        Location best = null;
        try {
            List<String> providers = lm.getProviders(true);
            if (providers == null) return null;
            for (String p : providers) {
                Location l = lm.getLastKnownLocation(p);
                if (l == null) continue;
                if (best == null || l.getTime() > best.getTime() + 20_000L || (Math.abs(l.getTime() - best.getTime()) <= 20_000L && l.getAccuracy() < best.getAccuracy())) {
                    best = l;
                }
            }
        } catch (SecurityException ignored) {}
        return best;
    }

    private static int getBatteryPercent(Context ctx) {
        try {
            IntentFilter f = new IntentFilter(Intent.ACTION_BATTERY_CHANGED);
            Intent st = ctx.registerReceiver(null, f);
            if (st == null) return -1;
            int level = st.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = st.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
            if (level >= 0 && scale > 0) return (int) ((level * 100f) / scale);
        } catch (Exception ignored) {}
        return -1;
    }

    private static String resolveDeviceToken(Context ctx) {
        try {
            java.lang.reflect.Method m = JarvisDeviceIdentity.class.getMethod("getDeviceToken", Context.class);
            Object r = m.invoke(null, ctx);
            return r != null ? String.valueOf(r) : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private static void postLocation(Context ctx, Location loc, String requestId) {
        lastPostTs = System.currentTimeMillis();
        lastSentLoc = loc;
        new Thread(() -> {
            try {
                String devId = JarvisDeviceIdentity.getDeviceId(ctx);
                String token = resolveDeviceToken(ctx);
                int bat = getBatteryPercent(ctx);

                JSONObject body = new JSONObject();
                body.put("deviceId", devId);
                body.put("lat", loc.getLatitude());
                body.put("lng", loc.getLongitude());
                body.put("accuracy", loc.getAccuracy());
                if (loc.hasSpeed()) body.put("speed", loc.getSpeed());
                if (loc.hasAltitude()) body.put("altitude", loc.getAltitude());
                if (bat >= 0) body.put("batteryLevel", bat);
                body.put("source", LocationManager.GPS_PROVIDER.equals(loc.getProvider()) ? "gps_realtime" : "cell_network");
                if (requestId != null && !requestId.isEmpty()) body.put("requestId", requestId);

                HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/devices/location").openConnection();
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("Connection", "keep-alive");
                c.setRequestProperty("x-device-id", devId);
                if (!token.isEmpty()) c.setRequestProperty("x-device-token", token);
                c.setConnectTimeout(3500);
                c.setReadTimeout(3500);
                c.setDoOutput(true);
                try (OutputStream os = c.getOutputStream()) {
                    os.write(body.toString().getBytes("UTF-8"));
                }
                c.getResponseCode();
                c.disconnect();
            } catch (Exception ignored) {}
        }).start();
    }

    // ==================== TELEMETRIA REAL DE SENSORES (0 TOKENS) ====================
    private static final String SENSOR_SOURCE_TYPE = "watch";
    private static volatile long lastSensorPostTs = 0L;

    public static void syncSensorsNow(Context ctx) {
        if (ctx == null) return;
        final Context app = ctx.getApplicationContext();
        new Thread(() -> syncSensorsIfEnabled(app, true), "JarvisSensorNow").start();
    }

    private static void syncSensorsIfEnabled(Context app, boolean forceOnDemand) {
        try {
            if ("other".equals(SENSOR_SOURCE_TYPE)) return;
            long now = System.currentTimeMillis();
            if (forceOnDemand && (now - lastSensorPostTs < 15_000L)) return;

            JSONObject prefs = fetchServerPrefs();
            if (prefs == null) return;
            if (!prefs.optBoolean("sensors_master_enabled", false)) return;

            if ("watch".equals(SENSOR_SOURCE_TYPE) && !prefs.optBoolean("sensors_watch_biometrics", false)) return;
            if ("phone".equals(SENSOR_SOURCE_TYPE) && !prefs.optBoolean("sensors_phone_environment", false)) return;

            String hrMode = prefs.optString("bio_hr_mode", "live_24h");
            boolean hrEnabled = prefs.optBoolean("bio_hr_enabled", true);
            String actMode = prefs.optString("bio_activity_mode", "workout_only");
            boolean actEnabled = prefs.optBoolean("bio_activity_enabled", true);
            String sleepMode = prefs.optString("bio_sleep_mode", "auto_night");
            boolean sleepEnabled = prefs.optBoolean("bio_sleep_enabled", true);

            boolean anyLive24h = (hrEnabled && "live_24h".equals(hrMode))
                    || (actEnabled && "live_24h".equals(actMode));
            boolean allManualOnly = (!hrEnabled || "manual_only".equals(hrMode))
                    && (!actEnabled || "manual_only".equals(actMode))
                    && (!sleepEnabled || "manual_only".equals(sleepMode));

            if (!forceOnDemand && allManualOnly) return;

            int intervalMin = prefs.optInt("sensors_sync_interval_min", 15);
            long minGapMs = anyLive24h ? 60_000L : Math.max(60_000L, intervalMin * 60_000L);
            if (!forceOnDemand) {
                if (!anyLive24h && intervalMin <= 0) return;
                if (now - lastSensorPostTs < minGapMs) return;
            }

            JSONObject metrics = new JSONObject();
            metrics.put("trigger_reason", forceOnDemand ? "manual_check" : (anyLive24h ? "live_24h" : "scheduled_sync"));

            // 1. Bateria, carregamento e temperatura (0 impacto de energia)
            Intent st = app.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (st != null) {
                int level = st.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = st.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
                if (level >= 0 && scale > 0) metrics.put("battery_pct", (int) ((level * 100f) / scale));
                int status = st.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                metrics.put("charging", status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL);
                int tempTenths = st.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1);
                if (tempTenths > 0) metrics.put("battery_temp_c", Math.round(tempTenths) / 10.0);
            }

            // 2. Sensores de hardware sob demanda (liga, lê 1 amostra e desliga na hora)
            SensorManager sm = (SensorManager) app.getSystemService(Context.SENSOR_SERVICE);
            if (sm != null) {
                boolean onBody = true;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    float ob = readSingleSensor(sm, Sensor.TYPE_LOW_LATENCY_OFFBODY_DETECT, 600L);
                    if (!Float.isNaN(ob) && ob == 0f) onBody = false;
                }
                metrics.put("on_wrist", onBody);
                boolean shouldReadHr = hrEnabled && (forceOnDemand || "live_24h".equals(hrMode) || "workout_only".equals(hrMode));
                if ("watch".equals(SENSOR_SOURCE_TYPE) && onBody && shouldReadHr
                        && ContextCompat.checkSelfPermission(app, Manifest.permission.BODY_SENSORS) == PackageManager.PERMISSION_GRANTED) {
                    float bpm = readSingleSensor(sm, Sensor.TYPE_HEART_RATE, 7000L);
                    if (!Float.isNaN(bpm) && bpm > 0f) metrics.put("heart_rate_bpm", Math.round(bpm));
                }

                boolean canSteps = (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q)
                        || (ContextCompat.checkSelfPermission(app, Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED);
                if (canSteps) {
                    float rawSteps = readSingleSensor(sm, Sensor.TYPE_STEP_COUNTER, 1800L);
                    if (!Float.isNaN(rawSteps) && rawSteps >= 0f) {
                        long totalBoot = Math.round(rawSteps);
                        android.content.SharedPreferences sp = app.getSharedPreferences("jarvis_bio_daily", Context.MODE_PRIVATE);
                        String today = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(new java.util.Date());
                        String savedDay = sp.getString("day", "");
                        long base = sp.getLong("base_steps", -1L);
                        long prevTotal = sp.getLong("last_boot_steps", totalBoot);
                        if (!today.equals(savedDay) || base < 0L || totalBoot < base) {
                            base = totalBoot;
                            sp.edit().putString("day", today).putLong("base_steps", base).apply();
                        }
                        long stepsToday = Math.max(0L, totalBoot - base);
                        long deltaRecent = Math.max(0L, totalBoot - prevTotal);
                        sp.edit().putLong("last_boot_steps", totalBoot).apply();

                        int bpmNow = metrics.optInt("heart_rate_bpm", 0);
                        String actType = "Repouso";
                        if (bpmNow >= 125 || deltaRecent >= 180) actType = "Treino Intenso";
                        else if (bpmNow >= 100 || deltaRecent >= 60) actType = "Caminhada";
                        else if (deltaRecent >= 15) actType = "Ativo Leve";

                        metrics.put("steps_today", stepsToday);
                        metrics.put("steps_since_boot", totalBoot);
                        metrics.put("calories_kcal", Math.round(stepsToday * 0.042));
                        metrics.put("distance_km", Math.round(stepsToday * 0.00075 * 100.0) / 100.0);
                        metrics.put("active_minutes", Math.round(stepsToday / 95.0));
                        metrics.put("activity_type", actType);
                    }
                }

                float lux = readSingleSensor(sm, Sensor.TYPE_LIGHT, 1200L);
                if (!Float.isNaN(lux) && lux >= 0f) metrics.put("light_lux", Math.round(lux));

                if ("phone".equals(SENSOR_SOURCE_TYPE)) {
                    float prox = readSingleSensor(sm, Sensor.TYPE_PROXIMITY, 1000L);
                    if (!Float.isNaN(prox) && prox >= 0f) metrics.put("proximity_cm", Math.round(prox * 10.0) / 10.0);
                }
            }

            if (metrics.length() == 0) return;

            String devId = JarvisDeviceIdentity.getDeviceId(app);
            String token = resolveDeviceToken(app);
            String devName = (Build.MODEL != null && !Build.MODEL.trim().isEmpty()) ? Build.MODEL.trim() : SENSOR_SOURCE_TYPE;

            JSONObject body = new JSONObject();
            body.put("deviceId", devId);
            body.put("deviceName", devName);
            body.put("sourceType", SENSOR_SOURCE_TYPE);
            body.put("metrics", metrics);

            HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/sensors/ingest").openConnection();
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("x-device-id", devId);
            if (!token.isEmpty()) c.setRequestProperty("x-device-token", token);
            c.setConnectTimeout(3500);
            c.setReadTimeout(3500);
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body.toString().getBytes("UTF-8"));
            }
            int code = c.getResponseCode();
            c.disconnect();
            if (code >= 200 && code < 300) {
                lastSensorPostTs = System.currentTimeMillis();
            }
        } catch (Exception ignored) {}
    }

    private static JSONObject fetchServerPrefs() {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/preferences").openConnection();
            c.setRequestMethod("GET");
            c.setConnectTimeout(3000);
            c.setReadTimeout(3000);
            if (c.getResponseCode() != 200) return null;
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(c.getInputStream(), "UTF-8"))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            JSONObject root = new JSONObject(sb.toString());
            JSONObject data = root.optJSONObject("data");
            return data != null ? data : root;
        } catch (Exception ignored) {
            return null;
        } finally {
            if (c != null) try { c.disconnect(); } catch (Exception ignored) {}
        }
    }

    private static float readSingleSensor(SensorManager sm, int sensorType, long timeoutMs) {
        Sensor sensor = sm.getDefaultSensor(sensorType);
        if (sensor == null) return Float.NaN;
        final float[] result = { Float.NaN };
        final CountDownLatch latch = new CountDownLatch(1);
        SensorEventListener listener = new SensorEventListener() {
            @Override public void onSensorChanged(SensorEvent e) {
                if (e == null || e.values == null || e.values.length == 0) return;
                float v = e.values[0];
                if (sensorType == Sensor.TYPE_HEART_RATE && v <= 0f) return;
                result[0] = v;
                latch.countDown();
            }
            @Override public void onAccuracyChanged(Sensor s, int acc) {}
        };
        try {
            sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL);
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        } finally {
            try { sm.unregisterListener(listener); } catch (Exception ignored) {}
        }
        return result[0];
    }

}
