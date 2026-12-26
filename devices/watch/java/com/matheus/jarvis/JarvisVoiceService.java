package com.matheus.jarvis;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.*;
import android.media.audiofx.*;
import android.os.*;
import android.speech.tts.TextToSpeech;
import android.util.Base64;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.util.*;

public class JarvisVoiceService extends Service {
    public static volatile JarvisVoiceService instance;
    private static final String BASE = "https://163.176.111.18";
    private Handler mainHandler;
    private TextToSpeech tts;
    private PowerManager.WakeLock wakeLock;
    private volatile boolean ttsReady = false;
    private volatile boolean running = true;
    private volatile boolean isSpeaking = false;
    private volatile long forceAwakeUntil = 0L;
    private volatile long continuousUntil = 0L;
    private volatile long chimeMuteUntil = 0L;
    private volatile long lastWakeTriggerMs = 0L;
    private volatile boolean wasAwakeUi = false;

    private volatile boolean prefWatchAlwaysListen = false;
    private volatile boolean prefSilent = false;
    private volatile boolean prefChime = true;
    private volatile int prefContinuousSec = 0;
    private volatile float prefGain = 1.8f;

    public static void wakeNow() {
        JarvisVoiceService svc = instance;
        if (svc != null) svc.triggerWakeInternal();
    }

    private void triggerWakeInternal() {
        if (!JarvisDeviceIdentity.isPaired(this)) {
            MainActivity.updateStatus("🔐 Vincule o relógio");
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastWakeTriggerMs < 1200L) return; // Evita duplo disparo
        lastWakeTriggerMs = now;

        // 1. Checa e grava os sinais vitais automaticamente em paralelo (silencioso, 0 tokens)
        JarvisLocationTracker.syncSensorsNow(this);

        // 2. Abre a escuta limpa (sem vibração e aguardando o bipe acabar antes de gravar)
        chimeMuteUntil = prefChime ? (now + 380L) : now;
        forceAwakeUntil = now + 12500L;
        wasAwakeUi = true;
        playChime(true);
        MainActivity.updateStatus("🎙️ Fale agora...");
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        mainHandler = new Handler(Looper.getMainLooper());

        NotificationChannel ch = new NotificationChannel("jarvis_watch_silent", "JARVIS Relógio", NotificationManager.IMPORTANCE_MIN);
        ch.enableVibration(false);
        ch.setSound(null, null);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.createNotificationChannel(ch);

        Notification n = new NotificationCompat.Builder(this, "jarvis_watch_silent")
                .setContentTitle("JARVIS Watch")
                .setContentText("Pronto no botão • Sinais ativos")
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setSilent(true)
                .setOngoing(true)
                .build();

        boolean hasMic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (!hasMic) {
                    stopSelf();
                    return;
                }
                int fgType = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                if (Build.VERSION.SDK_INT >= 34 && (ContextCompat.checkSelfPermission(this, Manifest.permission.BODY_SENSORS) == PackageManager.PERMISSION_GRANTED || ContextCompat.checkSelfPermission(this, "android.permission.health.READ_HEART_RATE") == PackageManager.PERMISSION_GRANTED)) {
                    fgType |= 256; // FOREGROUND_SERVICE_TYPE_HEALTH
                }
                startForeground(101, n, fgType);
            } else {
                startForeground(101, n);
            }
        } catch (SecurityException se) {
            stopSelf();
            return;
        }

        JarvisLocationTracker.startPeriodic(this);
        DeviceCommandExecutor.startMesh(this, "galaxy_watch");

        tts = new TextToSpeech(getApplicationContext(), st -> {
            if (st == TextToSpeech.SUCCESS) {
                int r = tts.setLanguage(new Locale("pt", "BR"));
                ttsReady = (r != TextToSpeech.LANG_MISSING_DATA && r != TextToSpeech.LANG_NOT_SUPPORTED);
            }
        });

        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvis:watch_voice");
                wakeLock.setReferenceCounted(false);
            }
        } catch (Exception ignored) {}

        new Thread(this::prefsLoop, "JarvisWatchPrefs").start();
        new Thread(this::listenLoop, "JarvisWatchAudio").start();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String act = intent.getAction();
            if ("ACTION_WAKE_NOW".equals(act) || "ACTION_WAKE_TV_MIC".equals(act)) {
                triggerWakeInternal();
            }
        }
        return START_STICKY;
    }

    private void prefsLoop() {
        while (running) {
            try {
                if (!JarvisDeviceIdentity.isPaired(this)) { Thread.sleep(5000L); continue; }
                HttpURLConnection c = (HttpURLConnection) new URL(BASE + "/api/v1/preferences").openConnection();
                c.setRequestProperty("x-device-id", JarvisDeviceIdentity.getDeviceId(this));
                c.setRequestProperty("x-device-token", JarvisDeviceIdentity.getDeviceToken(this));
                c.setConnectTimeout(3000);
                c.setReadTimeout(3000);
                if (c.getResponseCode() == 200) {
                    Scanner sc = new Scanner(c.getInputStream()).useDelimiter("\\A");
                    JSONObject j = new JSONObject(sc.hasNext() ? sc.next() : "{}");
                    JSONObject d = j.optJSONObject("data") != null ? j.getJSONObject("data") : j;
                    prefWatchAlwaysListen = false; // Relógio travado exclusivamente no botão físico
                    prefSilent = d.optBoolean("silent_text_only", false);
                    prefChime = d.optBoolean("chime_enabled", true);
                    prefContinuousSec = 0; // Desliga microfone imediatamente após responder
                    Object rawSens = d.opt("mic_sensitivity");
                    double sens = (rawSens instanceof Number) ? ((Number) rawSens).doubleValue()
                            : ("high".equalsIgnoreCase(String.valueOf(rawSens)) ? 2.2 : 1.4);
                    prefGain = (float) Math.max(1.5, Math.min(3.2, 1.2 + sens * 0.75));
                }
                c.disconnect();
            } catch (Exception ignored) {}
            try { Thread.sleep(60000L); } catch (InterruptedException ignored) {}
        }
    }

    private boolean canListenNow() {
        if (!JarvisDeviceIdentity.isPaired(this)) return false;
        if (isSpeaking) return false;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return false;
        long now = System.currentTimeMillis();
        if (now < forceAwakeUntil || now < continuousUntil) return true;
        return prefWatchAlwaysListen;
    }

    private void listenLoop() {
        int sr = 16000;
        int minBuf = AudioRecord.getMinBufferSize(sr, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int bufSize = Math.max(minBuf * 2, 8192);
        AudioRecord rec = null;
        double noiseFloor = 140.0;
        ArrayDeque<byte[]> preRoll = new ArrayDeque<>();

        while (running) {
            long now = System.currentTimeMillis();
            if (now < chimeMuteUntil) {
                preRoll.clear();
                try { Thread.sleep(50L); } catch (InterruptedException ignored) {}
                continue;
            }

            if (!canListenNow()) {
                if (rec != null) { try { rec.stop(); rec.release(); } catch (Exception ignored) {} rec = null; }
                try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
                if (wasAwakeUi && !isSpeaking) {
                    wasAwakeUi = false;
                    MainActivity.updateStatus("🟢 Pronto");
                }
                try { Thread.sleep(200L); } catch (InterruptedException ignored) {}
                continue;
            }

            try {
                if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(25000L);
                if (rec == null) {
                    rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, sr,
                            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
                    if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                        rec.release(); rec = null; Thread.sleep(300L); continue;
                    }
                    try {
                        if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(rec.getAudioSessionId()).setEnabled(true);
                        if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(rec.getAudioSessionId()).setEnabled(true);
                        if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(rec.getAudioSessionId()).setEnabled(true);
                    } catch (Exception ignored) {}
                    rec.startRecording();
                }

                short[] chunk = new short[1600];
                int n = rec.read(chunk, 0, chunk.length);
                if (n <= 0) continue;

                long sumSq = 0;
                byte[] pcmBytes = new byte[n * 2];
                for (int i = 0; i < n; i++) {
                    double tx = (chunk[i] * prefGain) / 30500.0;
                    int amp = (int) Math.round(Math.tanh(tx) * 30500.0);
                    sumSq += (long) amp * amp;
                    pcmBytes[i * 2] = (byte) (amp & 0xFF);
                    pcmBytes[i * 2 + 1] = (byte) ((amp >> 8) & 0xFF);
                }

                double rms = Math.sqrt((double) sumSq / n);
                double threshold = Math.max(200.0, Math.min(noiseFloor * 1.75, 560.0));
                boolean forced = System.currentTimeMillis() < forceAwakeUntil || System.currentTimeMillis() < continuousUntil;

                if (!forced && rms < threshold) {
                    noiseFloor = noiseFloor * 0.94 + rms * 0.06;
                    preRoll.addLast(pcmBytes);
                    while (preRoll.size() > 10) preRoll.removeFirst();
                    continue;
                }

                if (forced && rms < 165.0) {
                    preRoll.addLast(pcmBytes);
                    while (preRoll.size() > 8) preRoll.removeFirst();
                    continue;
                }

                MainActivity.updateStatus("🗣️ Ouvindo...");
                ByteArrayOutputStream utterance = new ByteArrayOutputStream();
                for (byte[] b : preRoll) utterance.write(b);
                preRoll.clear();
                utterance.write(pcmBytes);

                long startSpeak = System.currentTimeMillis();
                long lastVoice = startSpeak;

                while (running && canListenNow() && (System.currentTimeMillis() - startSpeak < 8500L)) {
                    int r = rec.read(chunk, 0, chunk.length);
                    if (r <= 0) continue;
                    long s2 = 0;
                    byte[] b2 = new byte[r * 2];
                    for (int i = 0; i < r; i++) {
                        double tx = (chunk[i] * prefGain) / 30500.0;
                        int a = (int) Math.round(Math.tanh(tx) * 30500.0);
                        s2 += (long) a * a;
                        b2[i * 2] = (byte) (a & 0xFF);
                        b2[i * 2 + 1] = (byte) ((a >> 8) & 0xFF);
                    }
                    utterance.write(b2);
                    double curRms = Math.sqrt((double) s2 / r);
                    if (curRms >= Math.max(150.0, threshold * 0.75)) lastVoice = System.currentTimeMillis();
                    else if (System.currentTimeMillis() - lastVoice > 1050L && utterance.size() > 12800) break;
                }

                byte[] fullPcm = utterance.toByteArray();
                if (fullPcm.length < 10000) continue;

                try { rec.stop(); rec.release(); } catch (Exception ignored) {}
                rec = null;
                forceAwakeUntil = 0L;

                MainActivity.updateStatus("🧠 Processando...");
                sendAudioTurn(fullPcm, sr, !forced);
            } catch (Exception e) {
                if (rec != null) { try { rec.stop(); rec.release(); } catch (Exception ignored) {} rec = null; }
                try { Thread.sleep(400L); } catch (InterruptedException ignored) {}
            }
        }
    }

    private void sendAudioTurn(byte[] pcm, int sr, boolean requireWake) {
        try {
            byte[] wav = buildWav(pcm, sr);
            JSONObject body = new JSONObject();
            body.put("audioBase64", Base64.encodeToString(wav, Base64.NO_WRAP));
            body.put("mimeType", "audio/wav");
            body.put("requireWakeWord", requireWake);
            body.put("sessionId", "sess_main_admin");
            body.put("deviceId", JarvisDeviceIdentity.getDeviceId(this));
            body.put("deviceToken", JarvisDeviceIdentity.getDeviceToken(this));
            body.put("deviceName", JarvisDeviceIdentity.getCustomName(this));
            body.put("deviceType", "watch");
            body.put("modelInfo", JarvisDeviceIdentity.getModelInfo());

            HttpURLConnection c = (HttpURLConnection) new URL(BASE + "/api/v1/voice/turn").openConnection();
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("x-device-id", JarvisDeviceIdentity.getDeviceId(this));
            c.setRequestProperty("x-device-token", JarvisDeviceIdentity.getDeviceToken(this));
            c.setConnectTimeout(6000);
            c.setReadTimeout(45000);
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body.toString().getBytes("UTF-8"));
            }

            int status = c.getResponseCode();
            InputStream is = status >= 200 && status < 300 ? c.getInputStream() : c.getErrorStream();
            Scanner sc = new Scanner(is, "UTF-8").useDelimiter("\\A");
            String raw = sc.hasNext() ? sc.next() : "{}";
            c.disconnect();

            if (status < 200 || status >= 300) {
                MainActivity.updateStatus("⚠️ HTTP " + status);
                return;
            }

            JSONObject res = new JSONObject(raw);
            boolean woke = res.optBoolean("woke", !requireWake);
            String reply = res.optString("reply", "");
            String transcript = res.optString("transcript", "");
            String audioB64 = res.optString("audioBase64", "");

            if (!woke && reply.isEmpty()) {
                MainActivity.updateStatus("🟢 Pronto");
                return;
            }

            if (transcript.toLowerCase().matches(".*(obrigado|pode descansar|encerrar|tchau).*")) {
                continuousUntil = 0L;
            } else if (prefContinuousSec > 0) {
                continuousUntil = System.currentTimeMillis() + (prefContinuousSec * 1000L);
            }

            if (reply.isEmpty() && woke) {
                chimeMuteUntil = prefChime ? (System.currentTimeMillis() + 380L) : 0L;
                forceAwakeUntil = System.currentTimeMillis() + 10000L;
                playChime(true);
                MainActivity.updateStatus("🎙️ Pode falar...");
                return;
            }

            playReply(reply, audioB64);
        } catch (Exception e) {
            MainActivity.updateStatus("❌ Rede: " + e.getClass().getSimpleName());
        }
    }

    private void playReply(String text, String audioB64) {
        String clean = (text == null ? "" : text).replaceAll("[*#_`~>|]", "").trim();
        if (prefSilent || (clean.isEmpty() && (audioB64 == null || audioB64.isEmpty()))) {
            MainActivity.updateStatus("🟢 Pronto");
            return;
        }
        isSpeaking = true;
        String preview = clean.length() > 34 ? clean.substring(0, 34) + "…" : clean;
        MainActivity.updateStatus(preview.isEmpty() ? "🔊 Respondendo..." : "🔊 " + preview);
        mainHandler.post(() -> {
            Runnable onDone = () -> {
                isSpeaking = false;
                MainActivity.updateStatus(System.currentTimeMillis() < continuousUntil ? "🎙️ Pode continuar..." : "🟢 Pronto");
            };
            Runnable speakTtsFallback = () -> {
                if (tts != null && ttsReady && !clean.isEmpty()) {
                    tts.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "watch_ans");
                    mainHandler.postDelayed(onDone, Math.max(2200L, clean.length() * 65L));
                } else {
                    onDone.run();
                }
            };
            if (audioB64 != null && !audioB64.isEmpty()) {
                try {
                    File f = File.createTempFile("jv_w_", ".mp3", getCacheDir());
                    try (FileOutputStream fos = new FileOutputStream(f)) { fos.write(Base64.decode(audioB64, Base64.DEFAULT)); }
                    MediaPlayer mp = new MediaPlayer();
                    mp.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
                    mp.setDataSource(f.getAbsolutePath());
                    mp.setOnCompletionListener(m -> { m.release(); f.delete(); onDone.run(); });
                    mp.setOnErrorListener((m, w, e) -> { m.release(); f.delete(); speakTtsFallback.run(); return true; });
                    mp.prepare();
                    mp.start();
                    mainHandler.postDelayed(() -> { if (isSpeaking) onDone.run(); }, 25000L);
                    return;
                } catch (Exception ignored) {}
            }
            speakTtsFallback.run();
        });
    }

    private void playChime(boolean up) {
        if (!prefChime) return;
        new Thread(() -> {
            try {
                int sr = 16000, len = (int) (sr * 0.13);
                short[] pcm = new short[len];
                double f1 = up ? 587.33 : 783.99, f2 = up ? 880.0 : 587.33;
                for (int i = 0; i < len; i++) {
                    double f = i < len / 2 ? f1 : f2;
                    double env = Math.min(1.0, i / 50.0) * (1.0 - (double) i / len);
                    pcm[i] = (short) (Math.sin(2.0 * Math.PI * f * i / sr) * 14000 * env);
                }
                AudioTrack t = new AudioTrack.Builder()
                        .setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                        .setAudioFormat(new AudioFormat.Builder()
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setSampleRate(sr)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                        .setBufferSizeInBytes(pcm.length * 2).setTransferMode(AudioTrack.MODE_STATIC).build();
                t.write(pcm, 0, pcm.length);
                t.play();
                Thread.sleep(150);
                t.release();
            } catch (Exception ignored) {}
        }).start();
    }

    private byte[] buildWav(byte[] pcm, int sr) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int totalDataLen = pcm.length + 36, byteRate = sr * 2;
        out.write("RIFF".getBytes());
        out.write(new byte[]{(byte)(totalDataLen & 0xff), (byte)((totalDataLen >> 8) & 0xff), (byte)((totalDataLen >> 16) & 0xff), (byte)((totalDataLen >> 24) & 0xff)});
        out.write("WAVEfmt ".getBytes());
        out.write(new byte[]{16, 0, 0, 0, 1, 0, 1, 0});
        out.write(new byte[]{(byte)(sr & 0xff), (byte)((sr >> 8) & 0xff), (byte)((sr >> 16) & 0xff), (byte)((sr >> 24) & 0xff)});
        out.write(new byte[]{(byte)(byteRate & 0xff), (byte)((byteRate >> 8) & 0xff), (byte)((byteRate >> 16) & 0xff), (byte)((byteRate >> 24) & 0xff)});
        out.write(new byte[]{2, 0, 16, 0});
        out.write("data".getBytes());
        out.write(new byte[]{(byte)(pcm.length & 0xff), (byte)((pcm.length >> 8) & 0xff), (byte)((pcm.length >> 16) & 0xff), (byte)((pcm.length >> 24) & 0xff)});
        out.write(pcm);
        return out.toByteArray();
    }

    @Override
    public void onDestroy() {
        JarvisLocationTracker.stopPeriodic();
        running = false;
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
        if (tts != null) tts.shutdown();
        instance = null;
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }
}
