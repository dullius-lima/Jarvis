package com.matheus.jarvis;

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
}
