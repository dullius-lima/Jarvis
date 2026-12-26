package com.matheus.jarvis;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.content.ContextCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

public class JarvisLocationTracker {
    private static final String BASE_URL = "https://163.176.111.18";
    private static final String SENSOR_SOURCE_TYPE = "watch";
    private static final long HEARTBEAT_SEC = 60L;

    private static ScheduledExecutorService scheduler;
    private static volatile boolean started = false;
    private static volatile long lastPostTs = 0L;
    private static volatile long lastSensorPostTs = 0L;
    private static volatile String lastSensorSummaryText = "";
    private static volatile String lastSensorError = "";
    private static final AtomicBoolean sensorSyncRunning = new AtomicBoolean(false);

    public static synchronized void startPeriodic(Context ctx) {
        if (started || ctx == null) return;
        final Context app = ctx.getApplicationContext();
        started = true;
        scheduler = Executors.newSingleThreadScheduledExecutor();
        scheduler.scheduleAtFixedRate(() -> {
            try {
                new Thread(() -> syncSensorsIfEnabled(app, false), "JarvisWatchBioTick").start();
            } catch (Exception ignored) {}
        }, 6, HEARTBEAT_SEC, TimeUnit.SECONDS);
    }

    public static synchronized void stopPeriodic() {
        started = false;
        if (scheduler != null) {
            try { scheduler.shutdownNow(); } catch (Exception ignored) {}
            scheduler = null;
        }
    }

    public static boolean hasLocationPermission(Context ctx) {
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    public static void fetchAndSendNow(Context ctx, String requestId) {
        if (ctx == null || !hasLocationPermission(ctx)) return;
        Context app = ctx.getApplicationContext();
        try {
            LocationManager lm = (LocationManager) app.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return;
            Location best = null;
            for (String p : lm.getProviders(true)) {
                Location l = lm.getLastKnownLocation(p);
                if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
            }
            if (best != null) postLocation(app, best, requestId);
        } catch (Exception ignored) {}
    }

    private static void postLocation(Context ctx, Location loc, String requestId) {
        lastPostTs = System.currentTimeMillis();
        new Thread(() -> {
            try {
                String devId = JarvisDeviceIdentity.getDeviceId(ctx);
                String token = JarvisDeviceIdentity.getDeviceToken(ctx);
                JSONObject body = new JSONObject();
                body.put("deviceId", devId);
                body.put("lat", loc.getLatitude());
                body.put("lng", loc.getLongitude());
                body.put("accuracy", loc.getAccuracy());
                if (requestId != null && !requestId.isEmpty()) body.put("requestId", requestId);
                HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/devices/location").openConnection();
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("x-device-id", devId);
                if (!token.isEmpty()) c.setRequestProperty("x-device-token", token);
                c.setConnectTimeout(3500);
                c.setReadTimeout(3500);
                c.setDoOutput(true);
                try (OutputStream os = c.getOutputStream()) { os.write(body.toString().getBytes("UTF-8")); }
                c.getResponseCode();
                c.disconnect();
            } catch (Exception ignored) {}
        }).start();
    }

    public static String syncSensorsBlocking(Context ctx) {
        if (ctx == null) return "ERR:Contexto indisponível no relógio.";
        Context app = ctx.getApplicationContext();
        if (!JarvisDeviceIdentity.isPaired(app)) return "ERR:Relógio sem chave JARVIS vinculada.";
        lastSensorPostTs = 0L;
        lastSensorSummaryText = "";
        lastSensorError = "";
        syncSensorsIfEnabled(app, true);
        if (!lastSensorSummaryText.isEmpty()) {
            return "ACK:Leitura direta do hardware concluída (" + lastSensorSummaryText + ").";
        }
        return lastSensorError.isEmpty()
                ? "ERR:Não foi possível ler os sensores físicos do relógio agora."
                : "ERR:" + lastSensorError;
    }

    public static void syncSensorsNow(Context ctx) {
        if (ctx == null) return;
        final Context app = ctx.getApplicationContext();
        new Thread(() -> syncSensorsIfEnabled(app, true), "JarvisSensorNow").start();
    }

    private static void syncSensorsIfEnabled(Context app, boolean forceOnDemand) {
        if (!sensorSyncRunning.compareAndSet(false, true)) return;
        PowerManager.WakeLock wl = null;
        HandlerThread sensorThread = null;
        try {
            if (!JarvisDeviceIdentity.isPaired(app)) {
                lastSensorError = "Relógio sem chave vinculada.";
                if (forceOnDemand) MainActivity.updateBio("🔒 Vincule a chave");
                return;
            }
            long now = System.currentTimeMillis();
            if (forceOnDemand && (now - lastSensorPostTs < 8_000L)) return;

            if (forceOnDemand) MainActivity.updateBio("💓 Medindo no pulso...");

            JSONObject prefs = fetchServerPrefs(app);
            if (prefs == null) {
                if (!forceOnDemand) return;
                prefs = new JSONObject();
            }
            if (!forceOnDemand && !prefs.optBoolean("sensors_master_enabled", true)) return;
            if (!forceOnDemand && !prefs.optBoolean("sensors_watch_biometrics", true)) return;

            String hrMode = prefs.optString("bio_hr_mode", "live_24h");
            boolean hrEnabled = prefs.optBoolean("bio_hr_enabled", true);
            int intervalMin = prefs.optInt("sensors_sync_interval_min", 15);
            boolean anyLive24h = hrEnabled && "live_24h".equals(hrMode);
            long minGapMs = anyLive24h ? 60_000L : Math.max(60_000L, intervalMin * 60_000L);
            if (!forceOnDemand && (now - lastSensorPostTs < minGapMs)) return;

            // Mantém CPU e LED óptico acordados durante a medição
            try {
                PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvis:watch_sensors");
                    wl.setReferenceCounted(false);
                    wl.acquire(24_000L);
                }
            } catch (Exception ignored) {}

            sensorThread = new HandlerThread("JarvisHardwareSensors");
            sensorThread.start();
            Handler sensorHandler = new Handler(sensorThread.getLooper());

            JSONObject metrics = new JSONObject();
            metrics.put("trigger_reason", forceOnDemand ? "manual_check" : (anyLive24h ? "live_24h" : "scheduled_sync"));

            // 1. Bateria e temperatura interna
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

            boolean permHrWear6 = ContextCompat.checkSelfPermission(app, "android.permission.health.READ_HEART_RATE") == PackageManager.PERMISSION_GRANTED;
            boolean permHrBgWear6 = ContextCompat.checkSelfPermission(app, "android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND") == PackageManager.PERMISSION_GRANTED;
            boolean permBodyLegacy = ContextCompat.checkSelfPermission(app, Manifest.permission.BODY_SENSORS) == PackageManager.PERMISSION_GRANTED;
            boolean permBody = permHrWear6 || permBodyLegacy;
            boolean permBodyBg = permHrBgWear6 || Build.VERSION.SDK_INT < 33
                    || ContextCompat.checkSelfPermission(app, Manifest.permission.BODY_SENSORS_BACKGROUND) == PackageManager.PERMISSION_GRANTED;
            boolean permAct = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                    || ContextCompat.checkSelfPermission(app, Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED;

            JSONObject diag = new JSONObject();
            diag.put("body_sensors", permBody);
            diag.put("read_heart_rate", permHrWear6);
            diag.put("read_health_bg", permHrBgWear6);
            diag.put("body_sensors_bg", permBodyBg);
            diag.put("activity_recognition", permAct);

            // 2. Auto-descoberta de todos os sensores físicos do aparelho (universal, 0 apps terceiros)
            SensorManager sm = (SensorManager) app.getSystemService(Context.SENSOR_SERVICE);
            if (sm != null) {
                List<Sensor> allSensors = sm.getSensorList(Sensor.TYPE_ALL);
                JSONArray discovered = new JSONArray();
                Sensor hrSensor = sm.getDefaultSensor(Sensor.TYPE_HEART_RATE);
                Sensor offBodySensor = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? sm.getDefaultSensor(Sensor.TYPE_LOW_LATENCY_OFFBODY_DETECT) : null;
                Sensor stepSensor = sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER);
                Sensor accelSensor = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
                Sensor lightSensor = sm.getDefaultSensor(Sensor.TYPE_LIGHT);
                Sensor pressureSensor = sm.getDefaultSensor(Sensor.TYPE_PRESSURE);
                Sensor skinTempSensor = null;
                Sensor spo2Sensor = null;

                for (Sensor sObj : allSensors) {
                    String sName = (sObj.getName() != null ? sObj.getName() : "") + " [" + sObj.getType() + "]";
                    if (discovered.length() < 30) discovered.put(sName);
                    String low = (sObj.getName() + " " + (Build.VERSION.SDK_INT >= 20 ? sObj.getStringType() : "")).toLowerCase(Locale.ROOT);
                    if (hrSensor == null && (low.contains("heart_rate") || low.contains("heart rate") || low.contains("hrm"))) hrSensor = sObj;
                    if (skinTempSensor == null && (low.contains("skin_temp") || low.contains("wrist_temp") || low.contains("body_temp") || sObj.getType() == Sensor.TYPE_AMBIENT_TEMPERATURE)) skinTempSensor = sObj;
                    if (spo2Sensor == null && (low.contains("spo2") || low.contains("oxygen"))) spo2Sensor = sObj;
                }
                diag.put("hardware_sensors_count", allSensors.size());
                diag.put("has_hr_sensor", hrSensor != null);
                diag.put("has_step_sensor", stepSensor != null);
                diag.put("has_skin_temp_sensor", skinTempSensor != null);
                diag.put("has_spo2_sensor", spo2Sensor != null);

                // 2A. Checagem no pulso
                boolean onBody = true;
                if (offBodySensor != null) {
                    float ob = readSensorFast(sm, offBodySensor, sensorHandler, 1000L, false);
                    if (!Float.isNaN(ob) && ob == 0f) onBody = false;
                }
                metrics.put("on_wrist", onBody);

                // 2B. Movimento real via acelerômetro (0.8s) para classificar repouso vs atividade
                double motionDelta = sampleAccelerometerMotion(sm, accelSensor, sensorHandler, 850L);
                if (motionDelta >= 0) metrics.put("motion_delta", Math.round(motionDelta * 100.0) / 100.0);

                // 2C. Batimentos Cardíacos direto no LED óptico (SENSOR_DELAY_NORMAL + latência 0 + fallback wake-up)
                if (permBody && (onBody || forceOnDemand) && (hrEnabled || forceOnDemand)) {
                    float bpm = readHeartRateDirect(sm, sensorHandler, forceOnDemand ? 16_000L : 10_000L, diag);
                    if (!Float.isNaN(bpm) && bpm >= 30f && bpm <= 230f) {
                        metrics.put("heart_rate_bpm", Math.round(bpm));
                    } else if (!diag.has("hr_note")) {
                        diag.put("hr_note", "LED óptico sem trava (verifique hr_registered/hr_events)");
                    }
                } else if (!permBody) {
                    diag.put("hr_note", "Permissão BODY_SENSORS negada no relógio");
                }

                // 2D. Temperatura de pele/ambiente (se exposta pelo hardware)
                if (skinTempSensor != null && permBody) {
                    float tc = readSensorFast(sm, skinTempSensor, sensorHandler, 2500L, false);
                    if (!Float.isNaN(tc) && tc >= 20f && tc <= 45f) {
                        metrics.put("skin_temp_c", Math.round(tc * 10.0) / 10.0);
                    }
                }

                // 2E. SpO2 direto (se exposto pelo hardware)
                if (spo2Sensor != null && permBody && forceOnDemand) {
                    float sp = readSensorFast(sm, spo2Sensor, sensorHandler, 6000L, true);
                    if (!Float.isNaN(sp) && sp >= 70f && sp <= 100f) {
                        metrics.put("spo2_pct", Math.round(sp));
                    }
                }

                // 2F. Passos reais do dia + Calorias + Distância + Atividade
                if (stepSensor != null && permAct) {
                    float rawSteps = readSensorFast(sm, stepSensor, sensorHandler, 2500L, false);
                    if (!Float.isNaN(rawSteps) && rawSteps >= 0f) {
                        long totalBoot = Math.round(rawSteps);
                        SharedPreferences sp = app.getSharedPreferences("jarvis_bio_daily", Context.MODE_PRIVATE);
                        String today = new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new java.util.Date());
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
                        if (bpmNow >= 125 || deltaRecent >= 180 || motionDelta >= 2.6) actType = "Treino Intenso";
                        else if (bpmNow >= 100 || deltaRecent >= 60 || motionDelta >= 1.3) actType = "Caminhada";
                        else if (deltaRecent >= 15 || motionDelta >= 0.45) actType = "Ativo Leve";

                        metrics.put("steps_today", stepsToday);
                        metrics.put("steps_since_boot", totalBoot);
                        metrics.put("calories_kcal", Math.round(stepsToday * 0.042));
                        metrics.put("distance_km", Math.round(stepsToday * 0.00075 * 100.0) / 100.0);
                        metrics.put("active_minutes", Math.round(stepsToday / 95.0));
                        metrics.put("activity_type", actType);
                    }
                } else if (!permAct) {
                    diag.put("steps_note", "Permissão ACTIVITY_RECOGNITION negada");
                }

                // 2G. Luz e Barômetro
                if (lightSensor != null) {
                    float lux = readSensorFast(sm, lightSensor, sensorHandler, 1000L, false);
                    if (!Float.isNaN(lux) && lux >= 0f) metrics.put("light_lux", Math.round(lux));
                }
                if (pressureSensor != null) {
                    float hpa = readSensorFast(sm, pressureSensor, sensorHandler, 1000L, false);
                    if (!Float.isNaN(hpa) && hpa > 300f) metrics.put("pressure_hpa", Math.round(hpa * 10.0) / 10.0);
                }

                metrics.put("sensor_diag", diag);
                metrics.put("discovered_sensors", discovered);
            }

            if (metrics.length() == 0) {
                lastSensorError = "Nenhum sensor retornou leitura.";
                return;
            }

            String devId = JarvisDeviceIdentity.getDeviceId(app);
            String token = JarvisDeviceIdentity.getDeviceToken(app);
            String devName = JarvisDeviceIdentity.getCustomName(app);
            if (devName == null || devName.trim().isEmpty() || "Não vinculado".equals(devName)) {
                devName = (Build.MODEL != null && !Build.MODEL.trim().isEmpty()) ? Build.MODEL.trim() : "Watch";
            }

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
            c.setConnectTimeout(4500);
            c.setReadTimeout(4500);
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body.toString().getBytes("UTF-8"));
            }
            int code = c.getResponseCode();
            c.disconnect();

            if (code >= 200 && code < 300) {
                lastSensorPostTs = System.currentTimeMillis();
                int bOut = metrics.optInt("heart_rate_bpm", 0);
                long stOut = metrics.optLong("steps_today", -1L);
                int batOut = metrics.optInt("battery_pct", -1);
                String msg;
                if (!permBody) {
                    msg = "⚠️ Libere BODY_SENSORS • Bat " + batOut + "%";
                    lastSensorError = "Permissão BODY_SENSORS negada no relógio.";
                } else {
                    msg = "💓 " + (bOut > 0 ? bOut + " bpm" : "-- bpm");
                    if (stOut >= 0) msg += " • " + stOut + "p";
                    if (batOut >= 0) msg += " • " + batOut + "%";
                    if (bOut <= 0 && diag.has("hr_note")) msg += " (" + diag.optString("hr_note") + ")";
                }
                lastSensorSummaryText = msg;
                MainActivity.updateBio(msg);
            } else {
                lastSensorError = "Servidor respondeu HTTP " + code;
                if (forceOnDemand) MainActivity.updateBio("⚠️ HTTP " + code);
            }
        } catch (Exception e) {
            lastSensorError = "Exceção: " + e.getMessage();
        } finally {
            if (sensorThread != null) try { sensorThread.quitSafely(); } catch (Exception ignored) {}
            if (wl != null && wl.isHeld()) try { wl.release(); } catch (Exception ignored) {}
            sensorSyncRunning.set(false);
        }
    }

        private static float readHeartRateDirect(SensorManager sm, Handler handler, long timeoutMs, JSONObject diag) {
        java.util.List<Sensor> candidates = new java.util.ArrayList<>();
        try {
            Sensor nonWake = sm.getDefaultSensor(Sensor.TYPE_HEART_RATE, false);
            Sensor wake = sm.getDefaultSensor(Sensor.TYPE_HEART_RATE, true);
            if (nonWake != null) candidates.add(nonWake);
            if (wake != null && wake != nonWake) candidates.add(wake);
            for (Sensor extra : sm.getSensorList(Sensor.TYPE_HEART_RATE)) {
                if (extra != null && !candidates.contains(extra)) candidates.add(extra);
            }
        } catch (Exception ignored) {}

        if (candidates.isEmpty()) {
            try { diag.put("hr_note", "Nenhum sensor TYPE_HEART_RATE listado"); } catch (Exception ignored) {}
            return Float.NaN;
        }

        long perSensorMs = Math.max(8_000L, timeoutMs / Math.max(1, Math.min(2, candidates.size())));
        int tested = 0;
        for (Sensor cand : candidates) {
            if (tested >= 2) break;
            tested++;
            final float[] result = { Float.NaN };
            final float[] lastRaw = { -1f };
            final int[] evCount = { 0 };
            final int[] lastAcc = { -99 };
            final CountDownLatch latch = new CountDownLatch(1);
            SensorEventListener listener = new SensorEventListener() {
                @Override
                public void onSensorChanged(SensorEvent e) {
                    if (e == null || e.values == null || e.values.length == 0) return;
                    evCount[0]++;
                    lastAcc[0] = e.accuracy;
                    float v = e.values[0];
                    lastRaw[0] = v;
                    if (v >= 30f && v <= 230f) {
                        result[0] = v;
                        latch.countDown();
                    }
                }
                @Override public void onAccuracyChanged(Sensor s, int acc) { lastAcc[0] = acc; }
            };
            boolean regOk = false;
            try {
                regOk = sm.registerListener(listener, cand, SensorManager.SENSOR_DELAY_NORMAL, 0, handler);
                if (regOk) latch.await(perSensorMs, TimeUnit.MILLISECONDS);
            } catch (Exception ex) {
                try { diag.put("hr_exception", ex.getClass().getSimpleName() + ": " + ex.getMessage()); } catch (Exception ignored) {}
            } finally {
                try { sm.unregisterListener(listener); } catch (Exception ignored) {}
            }
            try {
                diag.put("hr_sensor_tried", cand.getName());
                diag.put("hr_registered", regOk);
                diag.put("hr_events", evCount[0]);
                diag.put("hr_last_raw", lastRaw[0]);
                diag.put("hr_last_acc", lastAcc[0]);
            } catch (Exception ignored) {}
            if (!Float.isNaN(result[0])) return result[0];
        }
        try { diag.put("hr_note", "Sem BPM após testar " + tested + " sensor(es) HR"); } catch (Exception ignored) {}
        return Float.NaN;
    }

    private static float readSensorFast(SensorManager sm, Sensor sensor, Handler handler, long timeoutMs, boolean requirePositive) {
        if (sensor == null) return Float.NaN;
        final float[] result = { Float.NaN };
        final CountDownLatch latch = new CountDownLatch(1);
        SensorEventListener listener = new SensorEventListener() {
            @Override
            public void onSensorChanged(SensorEvent e) {
                if (e == null || e.values == null || e.values.length == 0) return;
                if (requirePositive && e.accuracy == SensorManager.SENSOR_STATUS_NO_CONTACT) return;
                float v = e.values[0];
                if (requirePositive && v <= 0f) return;
                result[0] = v;
                latch.countDown();
            }
            @Override public void onAccuracyChanged(Sensor s, int acc) {}
        };
        try {
            sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL, 0, handler);
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        } finally {
            try { sm.unregisterListener(listener); } catch (Exception ignored) {}
        }
        return result[0];
    }

    private static double sampleAccelerometerMotion(SensorManager sm, Sensor sensor, Handler handler, long durationMs) {
        if (sensor == null) return -1.0;
        final double[] maxDev = { 0.0 };
        final int[] samples = { 0 };
        SensorEventListener listener = new SensorEventListener() {
            @Override
            public void onSensorChanged(SensorEvent e) {
                if (e == null || e.values == null || e.values.length < 3) return;
                double mag = Math.sqrt(e.values[0] * e.values[0] + e.values[1] * e.values[1] + e.values[2] * e.values[2]);
                double dev = Math.abs(mag - 9.81);
                if (dev > maxDev[0]) maxDev[0] = dev;
                samples[0]++;
            }
            @Override public void onAccuracyChanged(Sensor s, int acc) {}
        };
        try {
            sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_UI, handler);
            Thread.sleep(durationMs);
        } catch (Exception ignored) {
        } finally {
            try { sm.unregisterListener(listener); } catch (Exception ignored) {}
        }
        return samples[0] > 0 ? maxDev[0] : -1.0;
    }

    private static JSONObject fetchServerPrefs(Context app) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/preferences").openConnection();
            c.setRequestMethod("GET");
            String devId = JarvisDeviceIdentity.getDeviceId(app);
            String token = JarvisDeviceIdentity.getDeviceToken(app);
            if (devId != null && !devId.isEmpty()) c.setRequestProperty("x-device-id", devId);
            if (token != null && !token.isEmpty()) c.setRequestProperty("x-device-token", token);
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
}
