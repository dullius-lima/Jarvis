package com.matheus.jarvis;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.OutputStream;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.net.HttpURLConnection;
import java.net.URL;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

public class JarvisHealthConnectBridge {
    private static final String TAG = "JARVIS-HC";
    private static final String BASE_URL = "https://163.176.111.18";
    private static final Executor HC_EXEC = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean syncing = new AtomicBoolean(false);
    private static volatile long lastSyncMs = 0L;

    public static boolean openPermissionsScreen(Context ctx) {
        if (ctx == null) return false;
        Context app = ctx.getApplicationContext();
        try {
            Intent i = new Intent("android.health.connect.action.MANAGE_HEALTH_PERMISSIONS");
            i.putExtra(Intent.EXTRA_PACKAGE_NAME, app.getPackageName());
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            app.startActivity(i);
            return true;
        } catch (Throwable t1) {
            try {
                Intent i2 = new Intent("android.health.connect.action.HEALTH_HOME_SETTINGS");
                i2.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                app.startActivity(i2);
                return true;
            } catch (Throwable t2) {
                try {
                    Intent i3 = new Intent("androidx.health.ACTION_HEALTH_CONNECT_SETTINGS");
                    i3.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    app.startActivity(i3);
                    return true;
                } catch (Throwable ignored) {
                    return false;
                }
            }
        }
    }

    public static String syncNowBlocking(Context ctx, boolean force) {
        if (ctx == null) return "ERR:Contexto indisponível.";
        if (Build.VERSION.SDK_INT < 34) {
            return "ERR:Health Connect nativo requer Android 14 ou superior.";
        }
        Context app = ctx.getApplicationContext();
        if (!JarvisDeviceIdentity.isPaired(app)) {
            return "ERR:Celular sem chave JARVIS vinculada.";
        }
        long now = System.currentTimeMillis();
        if (!force && (now - lastSyncMs < 5 * 60_000L)) {
            return "ACK:Health Connect já sincronizado recentemente.";
        }
        if (!syncing.compareAndSet(false, true)) {
            return "ACK:Sincronização do Health Connect já em andamento.";
        }

        try {
            Object hcm = app.getSystemService("healthconnect");
            if (hcm == null) {
                return "ERR:Serviço Health Connect não disponível neste aparelho.";
            }

            Instant nowInst = Instant.now();
            Instant startOfDay = LocalDate.now(ZoneId.systemDefault()).atStartOfDay(ZoneId.systemDefault()).toInstant();
            Instant last24h = nowInst.minus(Duration.ofHours(24));
            Instant last36h = nowInst.minus(Duration.ofHours(36));

            JSONObject metrics = new JSONObject();
            Set<String> origins = new HashSet<>();
            int grantedReads = 0;

            // 1. Batimentos (últimas 24h - pega amostra mais recente)
            List<?> hrRecs = readRecords(hcm, "android.health.connect.datatypes.HeartRateRecord", last24h, nowInst, 10);
            if (hrRecs != null) {
                grantedReads++;
                long latestBpm = -1;
                Instant latestTs = Instant.EPOCH;
                for (Object rec : hrRecs) {
                    collectOrigin(rec, origins);
                    List<?> samples = (List<?>) callNoArg(rec, "getSamples");
                    if (samples != null) {
                        for (Object smp : samples) {
                            Instant t = (Instant) callNoArg(smp, "getTime");
                            Number bpm = (Number) callNoArg(smp, "getBeatsPerMinute");
                            if (bpm != null && bpm.longValue() > 0 && (t == null || t.isAfter(latestTs))) {
                                latestBpm = bpm.longValue();
                                if (t != null) latestTs = t;
                            }
                        }
                    }
                }
                if (latestBpm > 0) metrics.put("heart_rate_bpm", latestBpm);
            }

            // 2. FC em Repouso (últimas 36h)
            List<?> rhrRecs = readRecords(hcm, "android.health.connect.datatypes.RestingHeartRateRecord", last36h, nowInst, 5);
            if (rhrRecs != null) {
                grantedReads++;
                if (!rhrRecs.isEmpty()) {
                    Object last = rhrRecs.get(0);
                    collectOrigin(last, origins);
                    Number bpm = (Number) callNoArg(last, "getBeatsPerMinute");
                    if (bpm != null && bpm.longValue() > 0) metrics.put("resting_hr_bpm", bpm.longValue());
                }
            }

            // 3. HRV (Variabilidade Cardíaca - essencial para Anéis e Recuperação)
            List<?> hrvRecs = readRecords(hcm, "android.health.connect.datatypes.HeartRateVariabilityRmssdRecord", last36h, nowInst, 5);
            if (hrvRecs != null) {
                grantedReads++;
                if (!hrvRecs.isEmpty()) {
                    Object last = hrvRecs.get(0);
                    collectOrigin(last, origins);
                    Number ms = (Number) callNoArg(last, "getHeartRateVariabilityMillis");
                    if (ms != null && ms.doubleValue() > 0) metrics.put("hrv_ms", Math.round(ms.doubleValue() * 10.0) / 10.0);
                }
            }

            // 4. SpO2 (Oxigenação)
            List<?> spo2Recs = readRecords(hcm, "android.health.connect.datatypes.OxygenSaturationRecord", last36h, nowInst, 5);
            if (spo2Recs != null) {
                grantedReads++;
                if (!spo2Recs.isEmpty()) {
                    Object last = spo2Recs.get(0);
                    collectOrigin(last, origins);
                    Object pctObj = callNoArg(last, "getPercentage");
                    Number val = (Number) callNoArg(pctObj, "getValue");
                    if (val != null && val.doubleValue() > 0) metrics.put("spo2_pct", Math.round(val.doubleValue()));
                }
            }

            // 5. Passos de hoje
            List<?> stepRecs = readRecords(hcm, "android.health.connect.datatypes.StepsRecord", startOfDay, nowInst, 200);
            if (stepRecs != null) {
                grantedReads++;
                long totalSteps = 0;
                for (Object rec : stepRecs) {
                    collectOrigin(rec, origins);
                    Number c = (Number) callNoArg(rec, "getCount");
                    if (c != null && c.longValue() > 0) totalSteps += c.longValue();
                }
                if (totalSteps > 0) metrics.put("steps_today", totalSteps);
            }

            // 6. Calorias ativas / totais de hoje
            List<?> calRecs = readRecords(hcm, "android.health.connect.datatypes.ActiveCaloriesBurnedRecord", startOfDay, nowInst, 100);
            if (calRecs != null) {
                grantedReads++;
                double kcal = 0;
                for (Object rec : calRecs) {
                    collectOrigin(rec, origins);
                    Object energy = callNoArg(rec, "getEnergy");
                    Number k = (Number) callNoArg(energy, "getInKilocalories");
                    if (k != null && k.doubleValue() > 0) kcal += k.doubleValue();
                }
                if (kcal > 0) metrics.put("calories_kcal", Math.round(kcal));
            }

            // 7. Sono + Estágios Profundo e REM (últimas 36h)
            List<?> sleepRecs = readRecords(hcm, "android.health.connect.datatypes.SleepSessionRecord", last36h, nowInst, 5);
            if (sleepRecs != null) {
                grantedReads++;
                if (!sleepRecs.isEmpty()) {
                    Object sess = sleepRecs.get(0);
                    collectOrigin(sess, origins);
                    Instant st = (Instant) callNoArg(sess, "getStartTime");
                    Instant en = (Instant) callNoArg(sess, "getEndTime");
                    if (st != null && en != null && en.isAfter(st)) {
                        double hrs = Duration.between(st, en).toMinutes() / 60.0;
                        metrics.put("sleep_hours", Math.round(hrs * 10.0) / 10.0);
                        metrics.put("sleep_quality", hrs >= 7.0 ? "Bom" : (hrs >= 5.5 ? "Moderado" : "Curto"));
                    }
                    List<?> stages = (List<?>) callNoArg(sess, "getStages");
                    if (stages != null) {
                        long deepMin = 0, remMin = 0;
                        for (Object sg : stages) {
                            Number tp = (Number) callNoArg(sg, "getType");
                            Instant sst = (Instant) callNoArg(sg, "getStartTime");
                            Instant sen = (Instant) callNoArg(sg, "getEndTime");
                            if (tp != null && sst != null && sen != null && sen.isAfter(sst)) {
                                long mins = Duration.between(sst, sen).toMinutes();
                                if (tp.intValue() == 5) deepMin += mins;
                                else if (tp.intValue() == 6) remMin += mins;
                            }
                        }
                        if (deepMin > 0) metrics.put("sleep_deep_min", deepMin);
                        if (remMin > 0) metrics.put("sleep_rem_min", remMin);
                    }
                }
            }

            // 8. Pressão Arterial (últimos 7 dias)
            List<?> bpRecs = readRecords(hcm, "android.health.connect.datatypes.BloodPressureRecord", nowInst.minus(Duration.ofDays(7)), nowInst, 3);
            if (bpRecs != null && !bpRecs.isEmpty()) {
                grantedReads++;
                Object last = bpRecs.get(0);
                collectOrigin(last, origins);
                Number sys = (Number) callNoArg(callNoArg(last, "getSystolic"), "getInMillimetersOfMercury");
                Number dia = (Number) callNoArg(callNoArg(last, "getDiastolic"), "getInMillimetersOfMercury");
                if (sys != null && dia != null && sys.doubleValue() > 40) {
                    metrics.put("blood_pressure_sys", Math.round(sys.doubleValue()));
                    metrics.put("blood_pressure_dia", Math.round(dia.doubleValue()));
                }
            }

            // 9. Temperatura corporal / Glicemia / Peso / Frequência Respiratória / Água
            List<?> tempRecs = readRecords(hcm, "android.health.connect.datatypes.BodyTemperatureRecord", last36h, nowInst, 3);
            if (tempRecs != null && !tempRecs.isEmpty()) {
                grantedReads++;
                Number tc = (Number) callNoArg(callNoArg(tempRecs.get(0), "getTemperature"), "getInCelsius");
                if (tc != null && tc.doubleValue() > 30) metrics.put("temperature_c", Math.round(tc.doubleValue() * 10.0) / 10.0);
            }

            List<?> rrRecs = readRecords(hcm, "android.health.connect.datatypes.RespiratoryRateRecord", last36h, nowInst, 3);
            if (rrRecs != null && !rrRecs.isEmpty()) {
                grantedReads++;
                Number rr = (Number) callNoArg(rrRecs.get(0), "getRate");
                if (rr != null && rr.doubleValue() > 4) metrics.put("respiratory_rate", Math.round(rr.doubleValue()));
            }

            List<?> gluRecs = readRecords(hcm, "android.health.connect.datatypes.BloodGlucoseRecord", nowInst.minus(Duration.ofDays(3)), nowInst, 3);
            if (gluRecs != null && !gluRecs.isEmpty()) {
                grantedReads++;
                Number mmol = (Number) callNoArg(callNoArg(gluRecs.get(0), "getLevel"), "getInMillimolesPerLiter");
                if (mmol != null && mmol.doubleValue() > 1) metrics.put("glucose_mg_dl", Math.round(mmol.doubleValue() * 18.0182));
            }

            List<?> wtRecs = readRecords(hcm, "android.health.connect.datatypes.WeightRecord", nowInst.minus(Duration.ofDays(30)), nowInst, 3);
            if (wtRecs != null && !wtRecs.isEmpty()) {
                grantedReads++;
                Number kg = (Number) callNoArg(callNoArg(wtRecs.get(0), "getWeight"), "getInKilograms");
                if (kg != null && kg.doubleValue() > 15) metrics.put("weight_kg", Math.round(kg.doubleValue() * 10.0) / 10.0);
            }

            List<?> hydRecs = readRecords(hcm, "android.health.connect.datatypes.HydrationRecord", startOfDay, nowInst, 50);
            if (hydRecs != null) {
                grantedReads++;
                double totalMl = 0;
                for (Object rec : hydRecs) {
                    Number liters = (Number) callNoArg(callNoArg(rec, "getVolume"), "getInLiters");
                    if (liters != null && liters.doubleValue() > 0) totalMl += liters.doubleValue() * 1000.0;
                }
                if (totalMl > 0) metrics.put("water_ml", Math.round(totalMl));
            }

            if (grantedReads == 0) {
                return "ERR:Nenhuma permissão liberada no Health Connect. Toque em 'Liberar Permissões Health Connect' no painel para autorizar o JARVIS Core.";
            }
            if (metrics.length() == 0) {
                lastSyncMs = System.currentTimeMillis();
                return "ACK:Health Connect autorizado, mas ainda sem medições novas de hoje (confira se Samsung Health ou o app do anel está sincronizado com o Health Connect).";
            }

            metrics.put("trigger_reason", force ? "manual_check" : "health_connect_sync");
            if (!origins.isEmpty()) {
                JSONArray origArr = new JSONArray();
                for (String o : origins) origArr.put(o);
                metrics.put("health_connect_origins", origArr);
            }

            String devId = JarvisDeviceIdentity.getDeviceId(app);
            String tok = JarvisDeviceIdentity.getDeviceToken(app);
            JSONObject body = new JSONObject();
            body.put("deviceId", "hc_" + devId);
            body.put("deviceName", "Health Connect Universal");
            body.put("sourceType", "ring_health_connect");
            body.put("metrics", metrics);

            HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/sensors/ingest").openConnection();
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("x-device-id", devId);
            if (!tok.isEmpty()) c.setRequestProperty("x-device-token", tok);
            c.setConnectTimeout(4500);
            c.setReadTimeout(4500);
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body.toString().getBytes("UTF-8"));
            }
            int code = c.getResponseCode();
            c.disconnect();

            if (code >= 200 && code < 300) {
                lastSyncMs = System.currentTimeMillis();
                return "ACK:Health Connect sincronizado (" + metrics.length() + " métricas enviadas ao Bio-Monitor).";
            }
            return "ERR:Servidor respondeu HTTP " + code + " ao enviar Health Connect.";
        } catch (Throwable t) {
            Log.w(TAG, "Erro HC: " + t.getMessage());
            return "ERR:Falha ao ler Health Connect: " + t.getMessage();
        } finally {
            syncing.set(false);
        }
    }

    private static void collectOrigin(Object rec, Set<String> out) {
        try {
            Object meta = callNoArg(rec, "getMetadata");
            Object origin = callNoArg(meta, "getDataOrigin");
            Object pkg = callNoArg(origin, "getPackageName");
            if (pkg != null && !String.valueOf(pkg).trim().isEmpty()) out.add(String.valueOf(pkg).trim());
        } catch (Throwable ignored) {}
    }

    private static Object callNoArg(Object target, String methodName) {
        if (target == null) return null;
        try {
            return target.getClass().getMethod(methodName).invoke(target);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static List<?> readRecords(Object hcm, String recordClassName, Instant start, Instant end, int pageSize) {
        try {
            Class<?> recCls = Class.forName(recordClassName);
            Class<?> tfBuilderCls = Class.forName("android.health.connect.TimeInstantRangeFilter$Builder");
            Object tfBuilder = tfBuilderCls.getConstructor().newInstance();
            tfBuilderCls.getMethod("setStartTime", Instant.class).invoke(tfBuilder, start);
            tfBuilderCls.getMethod("setEndTime", Instant.class).invoke(tfBuilder, end);
            Object timeFilter = tfBuilderCls.getMethod("build").invoke(tfBuilder);

            Class<?> tfBaseCls = Class.forName("android.health.connect.TimeRangeFilter");
            Class<?> reqBuilderCls = Class.forName("android.health.connect.ReadRecordsRequestUsingFilters$Builder");
            Object reqBuilder = reqBuilderCls.getConstructor(Class.class).newInstance(recCls);
            reqBuilderCls.getMethod("setTimeRangeFilter", tfBaseCls).invoke(reqBuilder, timeFilter);
            reqBuilderCls.getMethod("setAscending", boolean.class).invoke(reqBuilder, false);
            reqBuilderCls.getMethod("setPageSize", int.class).invoke(reqBuilder, pageSize);
            Object request = reqBuilderCls.getMethod("build").invoke(reqBuilder);

            Class<?> reqBaseCls = Class.forName("android.health.connect.ReadRecordsRequest");
            Class<?> recvCls = Class.forName("android.os.OutcomeReceiver");

            final CountDownLatch latch = new CountDownLatch(1);
            final AtomicReference<List<?>> resultRef = new AtomicReference<>(null);

            Object receiver = Proxy.newProxyInstance(recvCls.getClassLoader(), new Class<?>[]{ recvCls }, new InvocationHandler() {
                @Override
                public Object invoke(Object proxy, Method method, Object[] args) {
                    if ("onResult".equals(method.getName()) && args != null && args.length > 0 && args[0] != null) {
                        Object listObj = callNoArg(args[0], "getRecords");
                        if (listObj instanceof List) resultRef.set((List<?>) listObj);
                        latch.countDown();
                    } else if ("onError".equals(method.getName())) {
                        latch.countDown();
                    }
                    return null;
                }
            });

            Method readMethod = hcm.getClass().getMethod("readRecords", reqBaseCls, Executor.class, recvCls);
            readMethod.invoke(hcm, request, HC_EXEC, receiver);
            latch.await(3500L, TimeUnit.MILLISECONDS);
            return resultRef.get();
        } catch (Throwable ignored) {
            return null;
        }
    }
}
