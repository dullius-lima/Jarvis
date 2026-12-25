package com.matheus.jarvis;

import android.Manifest;
import android.animation.ValueAnimator;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.*;
import android.media.*;
import android.media.audiofx.*;
import android.net.wifi.WifiManager;
import android.os.*;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.util.Base64;
import android.view.*;
import android.view.animation.LinearInterpolator;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.util.*;
import java.nio.ByteBuffer;

public class JarvisVoiceService extends Service {
    private OpenWakeWordDetector owwDetector;
    public static volatile JarvisVoiceService instance;
    private static final String BASE = "https://163.176.111.18";
    private Handler mainHandler;
    private WindowManager wm;
    private EdgeGlowView glowView;
    private TextToSpeech tts;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private BroadcastReceiver screenStateReceiver;
    private volatile int lastOwnedRecSessionId = -1;
    private volatile long lastOwnedRecReleasedAt = 0L;
    private volatile boolean ttsReady = false;
    private volatile boolean running = true;
    private volatile boolean isSpeaking = false;
    private volatile AudioRecord activeRecRef = null;
    private volatile AutomaticGainControl activeAgc = null;
    private volatile NoiseSuppressor activeNs = null;
    private volatile AcousticEchoCanceler activeAec = null;
    private volatile boolean userPausedMic = false;
    private volatile boolean otherAppUsingMic = false;
    private volatile long otherAppMicReleaseUntil = 0L;
    private volatile int currentRecSessionId = -1;
    private AudioManager.AudioRecordingCallback recordingCallback;
    private volatile long externalMicPauseUntil = 0L;
    private volatile long speakingCooldownUntil = 0L;
    private final java.util.concurrent.atomic.AtomicInteger speakSeq = new java.util.concurrent.atomic.AtomicInteger(0);
    private volatile android.media.MediaPlayer activeBargeInPlayer = null;
    private volatile java.util.concurrent.CountDownLatch activePlaybackLatch = null;
    private final java.util.concurrent.ExecutorService voiceNetPool = java.util.concurrent.Executors.newSingleThreadExecutor();

    public void stopSpeakingNow() {
        speakSeq.incrementAndGet();
        isSpeaking = false;
        java.util.concurrent.CountDownLatch l = activePlaybackLatch;
        if (l != null) { try { l.countDown(); } catch (Exception ignored) {} }
        speakingCooldownUntil = System.currentTimeMillis() + 950L;
        if (owwDetector != null) owwDetector.resetBuffers();
        Runnable killer = () -> {
            android.media.MediaPlayer p = activeBargeInPlayer;
            activeBargeInPlayer = null;
            if (p != null) {
                try { if (p.isPlaying()) p.stop(); } catch (Exception ignored) {}
                try { p.release(); } catch (Exception ignored) {}
            }
            try { if (tts != null) tts.stop(); } catch (Exception ignored) {}
        };
        if (mainHandler != null) mainHandler.post(killer);
        else killer.run();
    }


    private volatile long forceAwakeUntil = 0L;
    private volatile long continuousUntil = 0L;

    private volatile boolean prefScreenOff = true;
    private volatile boolean prefOnlyUnlocked = false;
    private volatile boolean prefOnlyAppOpen = false;
    private volatile boolean prefPushToTalk = false;
    private volatile boolean prefSilent = false;
    private volatile boolean prefChime = true;
    private volatile int prefContinuousSec = 15;
    private volatile float prefSensitivity = 1.4f;
    private volatile float prefGain = 1.45f;

        private synchronized void releaseActiveRecorderImmediate() {
        try { if (activeAgc != null) { activeAgc.setEnabled(false); activeAgc.release(); } } catch (Exception ignored) {}
        try { if (activeNs != null) { activeNs.setEnabled(false); activeNs.release(); } } catch (Exception ignored) {}
        try { if (activeAec != null) { activeAec.setEnabled(false); activeAec.release(); } } catch (Exception ignored) {}
        activeAgc = null;
        activeNs = null;
        activeAec = null;
        AudioRecord r = activeRecRef;
        activeRecRef = null;
        if (currentRecSessionId > 0) { lastOwnedRecSessionId = currentRecSessionId; lastOwnedRecReleasedAt = System.currentTimeMillis(); }
        currentRecSessionId = -1;
        if (r != null) {
            try { r.stop(); } catch (Exception ignored) {}
            try { r.release(); } catch (Exception ignored) {}
        }
    }

    public static void pauseMicForExternalApp(long durationMs) {
        if (instance != null) {
            long until = System.currentTimeMillis() + Math.max(5000L, durationMs);
            if (until > instance.externalMicPauseUntil) instance.externalMicPauseUntil = until;
            instance.forceAwakeUntil = 0L;
            instance.continuousUntil = 0L;
            instance.stopSpeakingNow();
            instance.releaseActiveRecorderImmediate();
            JarvisFloatingOrbManager.setOrbState("idle");
            instance.updateNotifStatus("⏸️ Silencioso: outro app gravando áudio...");
        }
    }

    private boolean isExternalMicBusyNow() {
        long now = System.currentTimeMillis();
        if (now < otherAppMicReleaseUntil || now < externalMicPauseUntil) return true;
        if (otherAppUsingMic) { otherAppUsingMic = false; }
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                int mode = am.getMode();
                if (mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION || mode == AudioManager.MODE_RINGTONE) {
                    return true;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    List<AudioRecordingConfiguration> configs = am.getActiveRecordingConfigurations();
                    if (configs != null) {
                        for (AudioRecordingConfiguration cfg : configs) {
                            int _sid = cfg.getClientAudioSessionId();
                    if (_sid != currentRecSessionId && !(_sid == lastOwnedRecSessionId && (System.currentTimeMillis() - lastOwnedRecReleasedAt) < 3500L)) {
                                otherAppUsingMic = true;
                                otherAppMicReleaseUntil = now + 4500L;
                                return true;
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    private Notification buildStatusNotification(String msg) {
        Intent toggleIntent = new Intent(this, JarvisVoiceService.class);
        toggleIntent.setAction("ACTION_TOGGLE_MIC_PAUSE");
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent togglePi = PendingIntent.getService(this, 7711, toggleIntent, piFlags);
        String btnLabel = userPausedMic ? "▶️ Retomar Mic" : "⏸️ Pausar Mic";
        return new NotificationCompat.Builder(this, "jarvis_24h")
                .setContentTitle("JARVIS Escuta Ativa 24h")
                .setContentText(msg)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .addAction(0, btnLabel, togglePi)
                .setOnlyAlertOnce(true)
                .setOngoing(true)
                .build();
    }

    public static void playAlertChime() {
    if (instance != null && !SensitiveAppGuard.isProtectedNow()) {
      instance.playChime(true);
    }
  }

  public static void wakeNow() {
        if (SensitiveAppGuard.isProtectedNow()) return;
        if (instance != null) {
            if (instance.isSpeaking) { instance.stopSpeakingNow(); return; }
            instance.userPausedMic = false;
            instance.externalMicPauseUntil = 0L;
            instance.otherAppUsingMic = false;
            instance.forceAwakeUntil = System.currentTimeMillis() + 9000L;
            instance.playChime(true);
            JarvisFloatingOrbManager.setOrbState("active");
            JarvisLockWakeActivity.showIfScreenOffOrLocked(instance, "Ouvindo...");
        }
    }

    public static void onSecurityLockChanged(boolean locked) {
        if (instance != null) JarvisSensoryHelper.onSecurityLockChanged(instance, locked);
        if (instance != null && locked) {
            instance.forceAwakeUntil = 0L;
            instance.continuousUntil = 0L;
            instance.hideGlow();
            JarvisLockWakeActivity.dismissIfOpen();
        }
    }

    private static class EdgeGlowView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private float angle = 0f;
        private int mode = 1;
        private ValueAnimator anim;

        public EdgeGlowView(Context ctx) {
            super(ctx);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(12f);
        }
        public void setMode(int m) { this.mode = m; invalidate(); }

        @Override protected void onAttachedToWindow() {
            super.onAttachedToWindow();
            anim = ValueAnimator.ofFloat(0f, 360f);
            anim.setDuration(1100L);
            anim.setRepeatCount(ValueAnimator.INFINITE);
            anim.setInterpolator(new LinearInterpolator());
            anim.addUpdateListener(a -> { angle = (float) a.getAnimatedValue(); invalidate(); });
            anim.start();
        }
        @Override protected void onDetachedFromWindow() {
            if (anim != null) { anim.cancel(); anim = null; }
            super.onDetachedFromWindow();
        }
        @Override protected void onDraw(Canvas canvas) {
            int w = getWidth(), h = getHeight();
            if (w <= 0 || h <= 0) return;
            int[] c = mode == 1 ? new int[]{0xFFEF4444, 0xFFF87171, 0xFFDC2626, 0xFFEF4444}
                : mode == 2 ? new int[]{0xFF38BDF8, 0xFF818CF8, 0xFF22D3EE, 0xFF38BDF8}
                : new int[]{0xFF22D3EE, 0xFF34D399, 0xFF38BDF8, 0xFF22D3EE};
            SweepGradient sg = new SweepGradient(w / 2f, h / 2f, c, null);
            Matrix m = new Matrix();
            m.setRotate(angle, w / 2f, h / 2f);
            sg.setLocalMatrix(m);
            paint.setShader(sg);
            canvas.drawRect(5f, 5f, w - 5f, h - 5f, paint);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        JarvisLocationTracker.startPeriodic(this);
        owwDetector = new OpenWakeWordDetector(this);
        DeviceCommandExecutor.startMesh(this, "galaxy_s25");
        JarvisFloatingOrbManager.attach(this);
        instance = this;
        mainHandler = new Handler(Looper.getMainLooper());
        tts = new TextToSpeech(getApplicationContext(), st -> {
            if (st == TextToSpeech.SUCCESS) {
                int r = tts.setLanguage(new Locale("pt", "BR"));
                ttsReady = (r != TextToSpeech.LANG_MISSING_DATA && r != TextToSpeech.LANG_NOT_SUPPORTED);
            }
        });

        NotificationChannel ch = new NotificationChannel("jarvis_24h", "JARVIS Escuta Ativa 24h", NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
        Notification n = new NotificationCompat.Builder(this, "jarvis_24h")
            .setContentTitle("JARVIS Escuta Ativa 24h")
            .setContentText("Ouvindo 'Jarvis' em segundo plano")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(101, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } else {
            startForeground(101, n);
        }

        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvis:voice24h");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire();
            try {
                WifiManager wmNet = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wmNet != null) {
                    int wMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = wmNet.createWifiLock(wMode, "jarvis:wifi24h");
                    wifiLock.setReferenceCounted(false);
                    wifiLock.acquire();
                }
            } catch (Exception ignored) {}
            try {
                screenStateReceiver = new BroadcastReceiver() {
                    @Override public void onReceive(Context c, Intent i) {
                        if (i != null && Intent.ACTION_SCREEN_OFF.equals(i.getAction())) {
                            SensitiveAppGuard.clearOnScreenOff();
                            if (System.currentTimeMillis() >= otherAppMicReleaseUntil) otherAppUsingMic = false;
                            try { if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(); } catch (Exception ignored) {}
                            try { if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire(); } catch (Exception ignored) {}
                        }
                    }
                };
                IntentFilter sf = new IntentFilter();
                sf.addAction(Intent.ACTION_SCREEN_OFF);
                sf.addAction(Intent.ACTION_SCREEN_ON);
                if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenStateReceiver, sf, Context.RECEIVER_NOT_EXPORTED);
                else registerReceiver(screenStateReceiver, sf);
            } catch (Exception ignored) {}
        } catch (Exception ignored) {}

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                if (am != null) {
                    recordingCallback = new AudioManager.AudioRecordingCallback() {
                        @Override
                        public void onRecordingConfigChanged(List<AudioRecordingConfiguration> configs) {
                            boolean extActive = false;
                            if (configs != null) {
                                for (AudioRecordingConfiguration cfg : configs) {
                                    int _sid = cfg.getClientAudioSessionId();
                    if (_sid != currentRecSessionId && !(_sid == lastOwnedRecSessionId && (System.currentTimeMillis() - lastOwnedRecReleasedAt) < 3500L)) {
                                        extActive = true;
                                        break;
                                    }
                                }
                            }
                            if (extActive) {
                                otherAppUsingMic = true;
                                otherAppMicReleaseUntil = System.currentTimeMillis() + 5000L;
                                forceAwakeUntil = 0L;
                                continuousUntil = 0L;
                                stopSpeakingNow();
                                releaseActiveRecorderImmediate();
                                JarvisFloatingOrbManager.setOrbState("idle");
                                updateNotifStatus("⏸️ Silencioso: outro app usando microfone");
                            } else if (otherAppUsingMic) {
                                otherAppUsingMic = false;
                                otherAppMicReleaseUntil = System.currentTimeMillis() + 3500L;
                            }
                        }
                    };
                    am.registerAudioRecordingCallback(recordingCallback, mainHandler);
                }
            } catch (Exception ignored) {}
        }

        new Thread(this::prefsLoop, "JarvisPrefs").start();
        new Thread(this::listenLoop, "JarvisPhoneAudio").start();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        running = true;
        if (intent != null) {
            String act = intent.getAction();
            if ("ACTION_WAKE_NOW".equals(act)) {
                wakeNow();
            } else if ("ACTION_TOGGLE_MIC_PAUSE".equals(act)) {
                userPausedMic = !userPausedMic;
                if (userPausedMic) {
                    releaseActiveRecorderImmediate();
                    updateNotifStatus("⏸️ Microfone pausado manualmente");
                } else {
                    otherAppUsingMic = false;
                    externalMicPauseUntil = 0L;
                    updateNotifStatus("🎙️ Ouvindo 'Jarvis' em segundo plano");
                }
            }
        }
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        try {
            Intent restart = new Intent(getApplicationContext(), JarvisVoiceService.class);
            int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    ? (PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE)
                    : PendingIntent.FLAG_ONE_SHOT;
            PendingIntent pi = PendingIntent.getService(getApplicationContext(), 9912, restart, piFlags);
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,
                        SystemClock.elapsedRealtime() + 2000L, pi);
            }
        } catch (Exception ignored) {}
        super.onTaskRemoved(rootIntent);
    }

    private void updateNotifStatus(String msg) {
        try {
            getSystemService(NotificationManager.class).notify(101, buildStatusNotification(msg));
        } catch (Exception ignored) {}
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
                Scanner sc = new Scanner(c.getInputStream()).useDelimiter("\\A");
                JSONObject j = new JSONObject(sc.hasNext() ? sc.next() : "{}");
                JSONObject d = j.optJSONObject("data") != null ? j.getJSONObject("data") : j;
                prefScreenOff = d.optBoolean("listen_screen_off", true);
                prefOnlyUnlocked = d.optBoolean("listen_only_unlocked", false);
                prefOnlyAppOpen = d.optBoolean("listen_only_app_open", false);
                prefPushToTalk = d.optBoolean("push_to_talk_only", false);
                prefSilent = d.optBoolean("silent_text_only", false);
                prefChime = d.optBoolean("chime_enabled", true);
                prefContinuousSec = d.optInt("continuous_chat_seconds", 15);

                Object rawSens = d.opt("mic_sensitivity");
                if (rawSens instanceof Number) {
                    prefSensitivity = (float) Math.max(0.6, Math.min(2.5, ((Number) rawSens).doubleValue()));
                } else {
                    String sMode = String.valueOf(rawSens == null ? "balanced" : rawSens).toLowerCase(Locale.ROOT);
                    if ("high".equals(sMode)) prefSensitivity = 2.2f;
                    else if ("noisy".equals(sMode)) prefSensitivity = 0.9f;
                    else prefSensitivity = 1.4f;
                }
                prefGain = Math.max(1.35f, Math.min(2.85f, 1.15f + (prefSensitivity * 0.72f)));
            } catch (Exception ignored) {}
            try { Thread.sleep(30000L); } catch (InterruptedException ignored) {}
        }
    }

    private boolean canListenNow() {
        if (userPausedMic) return false;
        if (isExternalMicBusyNow()) return false;
        if (!JarvisDeviceIdentity.isPaired(this)) return false;
        PowerManager pmTmp = (PowerManager) getSystemService(POWER_SERVICE);
        if (pmTmp != null && !pmTmp.isInteractive() && SensitiveAppGuard.isProtectedNow()) {
            SensitiveAppGuard.clearOnScreenOff();
        }
        if (SensitiveAppGuard.isProtectedNow()) return false;
        if (MainActivity.isAppInForeground) return false;
        if (isSpeaking && (owwDetector == null || !owwDetector.isReady())) return false;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return false;
        if (System.currentTimeMillis() < forceAwakeUntil || System.currentTimeMillis() < continuousUntil) return true;
        if (prefOnlyAppOpen || prefPushToTalk) return false;

        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        KeyguardManager km = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
        boolean screenOn = pm == null || pm.isInteractive();
        boolean locked = km != null && km.isKeyguardLocked();
        if (!screenOn && !prefScreenOff) return false;
        if (locked && prefOnlyUnlocked) return false;
        return true;
    }

    private void listenLoop() {
        int sr = 16000;
        int minBuf = AudioRecord.getMinBufferSize(sr, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int bufSize = Math.max(minBuf * 2, 8192);
        AudioRecord rec = null;
        double noiseFloor = 95.0;
        double hpPrevIn = 0.0, hpPrevOut = 0.0, lpPrevOut = 0.0;
        ArrayDeque<byte[]> preRoll = new ArrayDeque<>();
        int consecutiveSpeechChunks = 0;
        int zeroRmsStreak = 0;

        while (running) {
            if (!canListenNow()) {
                if (rec != null || activeRecRef != null) { releaseActiveRecorderImmediate(); rec = null; }
                if (!SensitiveAppGuard.isProtectedNow()) JarvisFloatingOrbManager.setOrbState("idle");
                consecutiveSpeechChunks = 0;
                try { Thread.sleep(250L); } catch (InterruptedException ignored) {}
                continue;
            }

            try {
                if (rec == null) {
                    rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, sr,
                        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
                    if (rec.getState() != AudioRecord.STATE_INITIALIZED) { rec.release(); rec = null; Thread.sleep(400L); continue; }
                    try {
                        if (AutomaticGainControl.isAvailable()) { activeAgc = AutomaticGainControl.create(rec.getAudioSessionId()); if (activeAgc != null) activeAgc.setEnabled(true); }
                        if (NoiseSuppressor.isAvailable()) { activeNs = NoiseSuppressor.create(rec.getAudioSessionId()); if (activeNs != null) activeNs.setEnabled(true); }
                        if (AcousticEchoCanceler.isAvailable()) { activeAec = AcousticEchoCanceler.create(rec.getAudioSessionId()); if (activeAec != null) activeAec.setEnabled(true); }
                    } catch (Exception ignored) {}
                    activeRecRef = rec;
                    currentRecSessionId = rec.getAudioSessionId();
                    rec.startRecording();
                }

                short[] chunk = new short[1600]; // 100ms
                if (activeRecRef == null) { rec = null; continue; }
                int n = rec.read(chunk, 0, chunk.length);
                if (n <= 0) continue;

                long rawSq = 0;
                short[] filteredShorts = new short[n];
                byte[] pcmBytes = new byte[n * 2];
                for (int i = 0; i < n; i++) {
                    double x = chunk[i];
                    double hp = 0.90 * (hpPrevOut + x - hpPrevIn);
                    hpPrevIn = x; hpPrevOut = hp;
                    double bp = lpPrevOut + 0.85 * (hp - lpPrevOut);
                    lpPrevOut = bp;
                    rawSq += (long) (bp * bp);
                    int amp = Math.max(-32768, Math.min(32767, (int) (bp * prefGain)));
                    filteredShorts[i] = (short) amp;
                    pcmBytes[i * 2] = (byte) (amp & 0xFF);
                    pcmBytes[i * 2 + 1] = (byte) ((amp >> 8) & 0xFF);
                }

                // Barge-In por voz real: se você disser "Jarvis" enquanto ele fala, cala na hora e já escuta
                if (isSpeaking) {
                    preRoll.clear();
                    consecutiveSpeechChunks = 0;
                    if (owwDetector != null && owwDetector.isReady()) {
                        float bargeScore = owwDetector.processPcm16(filteredShorts, n, 0.68f);
                        if (bargeScore >= 0.72f) {
                            stopSpeakingNow();
                            forceAwakeUntil = System.currentTimeMillis() + 9000L;
                            playChime(true);
                            JarvisFloatingOrbManager.setOrbState("active");
                        }
                    }
                    continue;
                }
                if (System.currentTimeMillis() < speakingCooldownUntil) {
                    preRoll.clear();
                    consecutiveSpeechChunks = 0;
                    continue;
                }

                // Detecta se o próprio celular está tocando vídeo/áudio (YouTube, Reels, WhatsApp)
                AudioManager amCheck = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                boolean phoneMediaActive = (amCheck != null && amCheck.isMusicActive());

                double rms = Math.sqrt((double) rawSq / n);
                if (rms < 0.5) {
                    if (++zeroRmsStreak >= 25) {
                        zeroRmsStreak = 0;
                        releaseActiveRecorderImmediate();
                        rec = null;
                        Thread.sleep(300L);
                        continue;
                    }
                } else {
                    zeroRmsStreak = 0;
                }
                double baseThresh = Math.max(75.0, 185.0 / Math.max(0.6, prefSensitivity));
                double threshold = Math.max(baseThresh, Math.min(noiseFloor, 240.0) * 1.55);
                boolean forced = System.currentTimeMillis() < forceAwakeUntil || System.currentTimeMillis() < continuousUntil;

                float owwScore = (!forced && owwDetector != null && owwDetector.isReady())
                        ? owwDetector.processPcm16(filteredShorts, n, phoneMediaActive ? 0.56f : 0.42f)
                        : -1f;

                PowerManager pmLoop = (PowerManager) getSystemService(POWER_SERVICE);
                boolean isScreenOffNow = (pmLoop != null && !pmLoop.isInteractive());
                boolean localWakeHit = phoneMediaActive
                    ? (owwScore >= 0.60f && rms >= threshold * 1.35)
                    : (owwScore >= (isScreenOffNow ? 0.34f : 0.45f) && rms >= threshold);
                if (rms >= threshold) consecutiveSpeechChunks++;
                else if (isScreenOffNow && consecutiveSpeechChunks > 0 && rms >= threshold * 0.65) { /* tolera pausa entre silabas */ }
                else consecutiveSpeechChunks = 0;

                boolean owwOnline = (owwDetector != null && owwDetector.isReady());
                boolean sustainedSpeech = !phoneMediaActive && (isScreenOffNow
                    ? (consecutiveSpeechChunks >= 3 && rms >= threshold * 1.20)
                    : (owwOnline
                        ? (consecutiveSpeechChunks >= 5 && rms >= threshold * 1.55)
                        : (consecutiveSpeechChunks >= 3)));

                if (!forced && !localWakeHit && !sustainedSpeech) {
                    noiseFloor = noiseFloor * 0.94 + rms * 0.06;
                    preRoll.addLast(pcmBytes);
                    while (preRoll.size() > 10) preRoll.removeFirst(); // 1.0s pré-buffer completo
                    continue;
                }

                if (localWakeHit && !forced) {
                    playChime(true);
                    JarvisFloatingOrbManager.setOrbState("active");
                    JarvisLockWakeActivity.showIfScreenOffOrLocked(this, "Ouvindo...");
                }

                ByteArrayOutputStream utterance = new ByteArrayOutputStream();
                for (byte[] b : preRoll) utterance.write(b);
                preRoll.clear();
                utterance.write(pcmBytes);
                consecutiveSpeechChunks = 0;

                if (forced) JarvisFloatingOrbManager.setOrbState("active");
                long startSpeak = System.currentTimeMillis();
                long lastVoice = startSpeak;
                long silenceCutoffMs = localWakeHit ? 800L : 650L;

                while (running && canListenNow() && (System.currentTimeMillis() - startSpeak < 9500L)) {
                    int r = rec.read(chunk, 0, chunk.length);
                    if (r <= 0) continue;
                    long s2 = 0;
                    byte[] b2 = new byte[r * 2];
                    for (int i = 0; i < r; i++) {
                        double x = chunk[i];
                        double hp = 0.90 * (hpPrevOut + x - hpPrevIn);
                        hpPrevIn = x; hpPrevOut = hp;
                        double bp = lpPrevOut + 0.85 * (hp - lpPrevOut);
                        lpPrevOut = bp;
                        s2 += (long) (bp * bp);
                        int a = Math.max(-32768, Math.min(32767, (int) (bp * prefGain)));
                        b2[i * 2] = (byte) (a & 0xFF);
                        b2[i * 2 + 1] = (byte) ((a >> 8) & 0xFF);
                    }
                    utterance.write(b2);
                    double curRms = Math.sqrt((double) s2 / r);
                    if (curRms >= threshold * 0.80) lastVoice = System.currentTimeMillis();
                    else if (System.currentTimeMillis() - lastVoice > ((System.currentTimeMillis() - startSpeak > 1400L) ? 650L : silenceCutoffMs) && utterance.size() > 12800) break;
                }

                byte[] fullPcm = utterance.toByteArray();
                long checkSq = 0;
                for (int k = 0; k + 1 < fullPcm.length; k += 2) {
                    short sv = (short) ((fullPcm[k] & 0xFF) | (fullPcm[k + 1] << 8));
                    checkSq += (long) sv * sv;
                }
                double fullRms = fullPcm.length > 2 ? Math.sqrt((double) checkSq / (fullPcm.length / 2)) : 0;
                if (fullRms < 95.0) { JarvisFloatingOrbManager.setOrbState("idle"); continue; }
                if (fullPcm.length < 12800) { JarvisFloatingOrbManager.setOrbState("idle"); continue; }

                JarvisFloatingOrbManager.setOrbState("active");
                final byte[] pcmCopy = fullPcm;
                final boolean reqWake = (!forced && !localWakeHit);
                voiceNetPool.execute(() -> sendAudioTurn(pcmCopy, sr, reqWake));
            } catch (Exception e) {
                if (rec != null || activeRecRef != null) { releaseActiveRecorderImmediate(); rec = null; }
                try { Thread.sleep(400L); } catch (InterruptedException ignored) {}
            }
        }
    }

    private void sendAudioTurn(byte[] pcm, int sr, boolean requireWake) {
        try {
            if (SensitiveAppGuard.isProtectedNow()) return;
            updateNotifStatus("📤 Processando fala...");
            byte[] normPcm = normalizePcmSoft(pcm);
            byte[] compressed = encodeAacM4a(normPcm, sr);
            boolean isAac = (compressed != null && compressed.length > 600);
            byte[] payloadAudio = isAac ? compressed : buildWav(normPcm, sr);
            String devId = JarvisDeviceIdentity.getDeviceId(this);
            String devTok = JarvisDeviceIdentity.getDeviceToken(this);

            JSONObject body = new JSONObject();
            body.put("audioBase64", Base64.encodeToString(payloadAudio, Base64.NO_WRAP));
            body.put("mimeType", isAac ? "audio/mp4" : "audio/wav");
            body.put("requireWakeWord", requireWake);
            body.put("sessionId", "sess_main_admin");
            body.put("deviceId", devId);
            body.put("deviceName", JarvisDeviceIdentity.getCustomName(this));
            body.put("deviceType", JarvisDeviceIdentity.getDeviceType(this));
            body.put("modelInfo", JarvisDeviceIdentity.getModelInfo());
            body.put("deviceToken", devTok);
            body.put("chunkedAudio", true);

            HttpURLConnection c = (HttpURLConnection) new URL(BASE + "/api/v1/voice/turn").openConnection();
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("x-device-id", devId);
            c.setRequestProperty("x-device-token", devTok);
            c.setConnectTimeout(5000);
            c.setReadTimeout(50000);
            byte[] jsonBytes = body.toString().getBytes("UTF-8");
            c.setRequestProperty("Connection", "keep-alive");
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(jsonBytes.length);
            c.getOutputStream().write(jsonBytes);

            Scanner sc = new Scanner(c.getInputStream()).useDelimiter("\\A");
            JSONObject res = new JSONObject(sc.hasNext() ? sc.next() : "{}");
            boolean woke = res.optBoolean("woke", !requireWake);
            String reply = res.optString("reply", "");
            String transcript = res.optString("transcript", "");
            String audioB64 = res.optString("audioBase64", "");

            updateNotifStatus(transcript.isEmpty() ? "🎙️ Ouvindo 'Jarvis'..." : "👂 Ouviu: " + transcript);
            if (!woke && reply.isEmpty()) { JarvisFloatingOrbManager.setOrbState("idle"); return; }
            JarvisLockWakeActivity.showIfScreenOffOrLocked(this, reply.isEmpty() ? "Ouvindo..." : "Respondendo...");
            forceAwakeUntil = 0L;

            if (transcript.toLowerCase().matches(".*(obrigado|pode descansar|encerrar|tchau).*")) {
                continuousUntil = 0L;
            } else if (prefContinuousSec > 0) {
                continuousUntil = System.currentTimeMillis() + (prefContinuousSec * 1000L);
            }

            if (reply.isEmpty() && woke) {
                playChime(true);
                JarvisFloatingOrbManager.setOrbState("active");
                return;
            }

            updateNotifStatus("💬 " + (reply.length() > 70 ? reply.substring(0, 70) + "..." : reply));
            JarvisFloatingOrbManager.appendExternalTurn(this, transcript, reply);
      List<String> extraChunks = new ArrayList<>();
      org.json.JSONArray rcArr = res.optJSONArray("remainingChunks");
      if (rcArr != null) {
          for (int ci = 0; ci < rcArr.length(); ci++) {
              String cs = rcArr.optString(ci, "").trim();
              if (!cs.isEmpty()) extraChunks.add(cs);
          }
      }
      playReplyChunked(reply, audioB64, extraChunks);
        } catch (Exception e) {
            updateNotifStatus("❌ Erro conexão VM: " + e.getClass().getSimpleName());
            JarvisFloatingOrbManager.setOrbState("idle");
        }
    }

    private File fetchTtsMp3WithRetry(String sentence, int expectedSeq) {
        if (sentence == null || sentence.trim().isEmpty()) return null;
        String devId = JarvisDeviceIdentity.getDeviceId(this);
        String devTok = JarvisDeviceIdentity.getDeviceToken(this);
        for (int attempt = 0; attempt < 2; attempt++) {
            if (speakSeq.get() != expectedSeq) return null;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(BASE + "/api/v1/audio/speak").openConnection();
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("x-device-id", devId);
                c.setRequestProperty("x-device-token", devTok);
                c.setConnectTimeout(4500);
                c.setReadTimeout(11000);
                c.setDoOutput(true);
                JSONObject b = new JSONObject();
                b.put("text", sentence.trim());
                b.put("mode", "auto");
                byte[] bytes = b.toString().getBytes("UTF-8");
                c.setFixedLengthStreamingMode(bytes.length);
                c.getOutputStream().write(bytes);
                if (c.getResponseCode() == 200) {
                    Scanner sc = new Scanner(c.getInputStream()).useDelimiter("\\A");
                    JSONObject j = new JSONObject(sc.hasNext() ? sc.next() : "{}");
                    String b64 = j.optString("audioBase64", "");
                    if (!b64.isEmpty()) {
                        File f = File.createTempFile("jv_ph_c_", ".mp3", getCacheDir());
                        try (FileOutputStream fos = new FileOutputStream(f)) {
                            fos.write(Base64.decode(b64, Base64.DEFAULT));
                        }
                        return f;
                    }
                }
            } catch (Exception ignored) {
            } finally {
                if (c != null) try { c.disconnect(); } catch (Exception ignored) {}
            }
            try { Thread.sleep(250L); } catch (InterruptedException ignored) {}
        }
        return null;
    }

    private void playReply(String text, String audioB64) {
        playReplyChunked(text, audioB64, Collections.emptyList());
    }

    private void playReplyChunked(String text, String audioB64, List<String> remainingChunks) {
        if (SensitiveAppGuard.isProtectedNow() || isExternalMicBusyNow()) { JarvisFloatingOrbManager.setOrbState("idle"); return; }
        String clean = (text == null ? "" : text).replaceAll("[*#_`~>|]", "").trim();
        if (prefSilent || (clean.isEmpty() && (audioB64 == null || audioB64.isEmpty()))) {
            if (System.currentTimeMillis() < continuousUntil) JarvisFloatingOrbManager.setOrbState("active");
            else JarvisFloatingOrbManager.setOrbState("idle");
            return;
        }
        final int mySpeakSeq = speakSeq.incrementAndGet();
        isSpeaking = true;
        requestAudioDucking(true);
        JarvisFloatingOrbManager.setOrbState("active");
        JarvisLockWakeActivity.updateStatusIfVisible("Respondendo...");

        final File END_SENTINEL = new File("__JARVIS_END__");
        final java.util.concurrent.LinkedBlockingQueue<File> audioQueue = new java.util.concurrent.LinkedBlockingQueue<>();
        final List<String> extras = remainingChunks != null ? new ArrayList<>(remainingChunks) : Collections.emptyList();

        Runnable onDone = () -> mainHandler.post(() -> {
            if (speakSeq.get() != mySpeakSeq) return;
            isSpeaking = false;
            activeBargeInPlayer = null;
            activePlaybackLatch = null;
            speakingCooldownUntil = System.currentTimeMillis() + 950L;
            if (owwDetector != null) owwDetector.resetBuffers();
            requestAudioDucking(false);
            if (System.currentTimeMillis() < continuousUntil && !SensitiveAppGuard.isProtectedNow()) {
                JarvisFloatingOrbManager.setOrbState("active");
            } else {
                JarvisFloatingOrbManager.setOrbState("idle");
            }
        });

        new Thread(() -> {
            try {
                if (audioB64 != null && !audioB64.isEmpty()) {
                    File f0 = File.createTempFile("jv_ph_0_", ".mp3", getCacheDir());
                    try (FileOutputStream fos = new FileOutputStream(f0)) {
                        fos.write(Base64.decode(audioB64, Base64.DEFAULT));
                    }
                    audioQueue.offer(f0);
                } else if (!clean.isEmpty()) {
                    File retry0 = fetchTtsMp3WithRetry(clean.length() > 360 ? clean.substring(0, 360) : clean, mySpeakSeq);
                    if (retry0 != null) audioQueue.offer(retry0);
                }
                for (String chunkTxt : extras) {
                    if (speakSeq.get() != mySpeakSeq) break;
                    File fx = fetchTtsMp3WithRetry(chunkTxt, mySpeakSeq);
                    if (fx != null) {
                        if (speakSeq.get() != mySpeakSeq) { try { fx.delete(); } catch (Exception ignored) {} break; }
                        audioQueue.offer(fx);
                    }
                }
            } catch (Exception ignored) {
            } finally {
                audioQueue.offer(END_SENTINEL);
            }
        }, "JarvisTtsPrefetch").start();

        new Thread(() -> {
            int playedCount = 0;
            try {
                while (speakSeq.get() == mySpeakSeq) {
                    File nextFile = audioQueue.poll(18, java.util.concurrent.TimeUnit.SECONDS);
                    if (nextFile == null || nextFile == END_SENTINEL) break;
                    if (speakSeq.get() != mySpeakSeq) { try { nextFile.delete(); } catch (Exception ignored) {} break; }

                    final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
                    activePlaybackLatch = latch;
                    final MediaPlayer[] mpRef = new MediaPlayer[1];
                    try {
                        MediaPlayer mp = new MediaPlayer();
                        mp.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
                        mpRef[0] = mp;
                        activeBargeInPlayer = mp;
                        mp.setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build());
                        mp.setDataSource(nextFile.getAbsolutePath());
                        mp.setOnCompletionListener(m -> latch.countDown());
                        mp.setOnErrorListener((m, w, e) -> { latch.countDown(); return true; });
                        mp.prepare();
                        if (speakSeq.get() == mySpeakSeq) {
                            mp.start();
                            playedCount++;
                            latch.await(45, java.util.concurrent.TimeUnit.SECONDS);
                        }
                    } catch (Exception ignored) {
                    } finally {
                        activePlaybackLatch = null;
                        if (mpRef[0] != null) {
                            if (activeBargeInPlayer == mpRef[0]) activeBargeInPlayer = null;
                            try { if (mpRef[0].isPlaying()) mpRef[0].stop(); } catch (Exception ignored) {}
                            try { mpRef[0].release(); } catch (Exception ignored) {}
                        }
                        try { nextFile.delete(); } catch (Exception ignored) {}
                    }
                }
            } catch (Exception ignored) {
            } finally {
                File leftover;
                while ((leftover = audioQueue.poll()) != null) {
                    if (leftover != END_SENTINEL) try { leftover.delete(); } catch (Exception ignored) {}
                }
            }

            if (playedCount == 0 && speakSeq.get() == mySpeakSeq && tts != null && ttsReady && !clean.isEmpty()) {
                mainHandler.post(() -> {
                    tts.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "ph_ans_offline");
                    mainHandler.postDelayed(onDone, Math.max(2200L, clean.length() * 65L));
                });
            } else {
                onDone.run();
            }
        }, "JarvisTtsPlayer").start();
    }

    private void playChime(boolean up) {
        if (!prefChime || SensitiveAppGuard.isProtectedNow() || isExternalMicBusyNow()) return;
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
                    .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(sr).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setBufferSizeInBytes(pcm.length * 2).setTransferMode(AudioTrack.MODE_STATIC).build();
                t.write(pcm, 0, pcm.length);
                t.play();
                Thread.sleep(150);
                t.release();
            } catch (Exception ignored) {}
        }).start();
    }

    private void showGlow(int mode) { if (true) return;
        if (SensitiveAppGuard.isProtectedNow()) return;
        mainHandler.post(() -> {
            try {
                if (!Settings.canDrawOverlays(this)) return;
                if (wm == null) wm = (WindowManager) getSystemService(WINDOW_SERVICE);
                if (glowView == null) {
                    glowView = new EdgeGlowView(this);
                    int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
                    wm.addView(glowView, new WindowManager.LayoutParams(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, flags, PixelFormat.TRANSLUCENT));
                }
                glowView.setMode(mode);
                glowView.setVisibility(View.VISIBLE);
            } catch (Exception ignored) {}
        });
    }

    private void hideGlow() {
        mainHandler.post(() -> { if (glowView != null) glowView.setVisibility(View.GONE); });
    }


    private AudioFocusRequest activeFocusReq = null;

    private void requestAudioDucking(boolean gain) {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (gain) {
                    activeFocusReq = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                        .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build())
                        .build();
                    am.requestAudioFocus(activeFocusReq);
                } else if (activeFocusReq != null) {
                    am.abandonAudioFocusRequest(activeFocusReq);
                    activeFocusReq = null;
                }
            } else {
                if (gain) am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
                else am.abandonAudioFocus(null);
            }
        } catch (Exception ignored) {}
    }

    private byte[] normalizePcmSoft(byte[] pcm) {
        if (pcm == null || pcm.length < 4) return pcm;
        int samples = pcm.length / 2;
        long sumSq = 0L;
        int activeCount = 0;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            int sv = (short) ((pcm[i] & 0xFF) | (pcm[i + 1] << 8));
            int a = Math.abs(sv);
            if (a > 120) {
                sumSq += (long) sv * sv;
                activeCount++;
            }
        }
        double activeRms = activeCount > 40 ? Math.sqrt((double) sumSq / activeCount) : 0.0;
        if (activeRms < 45.0) return pcm;
        double targetRms = 5600.0;
        double gain = Math.max(1.0, Math.min(4.2, targetRms / activeRms));
        if (gain <= 1.08) return pcm;
        byte[] out = new byte[pcm.length];
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            short sv = (short) ((pcm[i] & 0xFF) | (pcm[i + 1] << 8));
            double x = (sv * gain) / 30500.0;
            // Soft-limiter tanh: amplifica voz distante sem clipar picos próximos
            int v = (int) Math.round(Math.tanh(x) * 30500.0);
            if (v > 32767) v = 32767;
            else if (v < -32768) v = -32768;
            out[i] = (byte) (v & 0xFF);
            out[i + 1] = (byte) ((v >> 8) & 0xFF);
        }
        return out;
    }

    private byte[] encodeAacM4a(byte[] pcm, int sr) {
        MediaCodec codec = null;
        MediaMuxer muxer = null;
        File tmp = null;
        try {
            tmp = File.createTempFile("jv_aac_", ".m4a", getCacheDir());
            MediaFormat fmt = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, sr, 1);
            fmt.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
            fmt.setInteger(MediaFormat.KEY_BIT_RATE, 32000);
            fmt.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384);

            codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
            codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();

            muxer = new MediaMuxer(tmp.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            int trackIdx = -1;
            boolean muxerStarted = false;
            boolean inputDone = false;
            boolean outputDone = false;
            int offset = 0;
            long totalSamples = 0;

            while (!outputDone) {
                if (!inputDone) {
                    int inIdx = codec.dequeueInputBuffer(5000);
                    if (inIdx >= 0) {
                        ByteBuffer inBuf = codec.getInputBuffer(inIdx);
                        if (inBuf != null) {
                            inBuf.clear();
                            int rem = pcm.length - offset;
                            if (rem <= 0) {
                                codec.queueInputBuffer(inIdx, 0, 0, (totalSamples * 1000000L) / sr, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                                inputDone = true;
                            } else {
                                int chunkSz = Math.min(inBuf.capacity(), rem);
                                chunkSz -= (chunkSz % 2);
                                inBuf.put(pcm, offset, chunkSz);
                                long pts = (totalSamples * 1000000L) / sr;
                                totalSamples += (chunkSz / 2);
                                offset += chunkSz;
                                codec.queueInputBuffer(inIdx, 0, chunkSz, pts, 0);
                            }
                        }
                    }
                }
                int outIdx = codec.dequeueOutputBuffer(info, 5000);
                if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    if (!muxerStarted) {
                        trackIdx = muxer.addTrack(codec.getOutputFormat());
                        muxer.start();
                        muxerStarted = true;
                    }
                } else if (outIdx >= 0) {
                    ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                    if (outBuf != null && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && info.size > 0 && muxerStarted) {
                        outBuf.position(info.offset);
                        outBuf.limit(info.offset + info.size);
                        muxer.writeSampleData(trackIdx, outBuf, info);
                    }
                    codec.releaseOutputBuffer(outIdx, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true;
                }
            }
            if (muxerStarted) { muxer.stop(); }
            muxer.release(); muxer = null;
            codec.stop(); codec.release(); codec = null;
            try (FileInputStream fis = new FileInputStream(tmp)) {
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int r;
                while ((r = fis.read(buf)) != -1) baos.write(buf, 0, r);
                return baos.toByteArray();
            }
        } catch (Throwable ignored) {
            return null;
        } finally {
            try { if (codec != null) { codec.stop(); codec.release(); } } catch (Throwable ignored) {}
            try { if (muxer != null) muxer.release(); } catch (Throwable ignored) {}
            try { if (tmp != null) tmp.delete(); } catch (Throwable ignored) {}
        }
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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && recordingCallback != null) {
            try { AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE); if (am != null) am.unregisterAudioRecordingCallback(recordingCallback); } catch (Exception ignored) {}
        }
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) {}
        try { if (screenStateReceiver != null) { unregisterReceiver(screenStateReceiver); screenStateReceiver = null; } } catch (Exception ignored) {}
        JarvisFloatingOrbManager.setOrbState("idle");
        if (tts != null) tts.shutdown();
        JarvisFloatingOrbManager.detach();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent i) { return null; }
}
