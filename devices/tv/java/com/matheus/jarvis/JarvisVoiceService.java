package com.matheus.jarvis;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.media.audiofx.AcousticEchoCanceler;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Scanner;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class JarvisVoiceService extends Service {
    public static volatile JarvisVoiceService instance;
    private static final String BASE_URL = "https://163.176.111.18";
    private static final String CHANNEL_ID = "jarvis_tv_mesh";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService netPool = Executors.newSingleThreadExecutor();
    private SpeechRecognizer speechRecognizer;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean isListening = false;
    private volatile long lastWakeTriggerMs = 0L;
    private String lastPartialText = "";
    private Runnable listenWatchdog;

    @Override
    public void onCreate() {
        super.onCreate();
        JarvisLocationTracker.startPeriodic(this);
        instance = this;
        startLightweightForeground();
        if (JarvisDeviceIdentity.isPaired(this)) {
            DeviceCommandExecutor.startMesh(this, JarvisDeviceIdentity.getDeviceId(this));
            DeviceCommandExecutor.forceReconnect(this);
        }
        initTts();
    }

    private void startLightweightForeground() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "JARVIS TV", NotificationManager.IMPORTANCE_MIN);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
            Notification n = new Notification.Builder(this, CHANNEL_ID)
                    .setContentTitle("JARVIS TV conectado")
                    .setContentText("Pronto para o botão do controle ou comandos do celular")
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                    .build();
            try { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(1002, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); else startForeground(1002, n); } catch (Throwable t) { try { startForeground(1002, n); } catch (Throwable ignored) {} }
        }
    }

    private void initTts() {
        try {
            tts = new TextToSpeech(getApplicationContext(), status -> {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    tts.setLanguage(new Locale("pt", "BR"));
                    tts.setSpeechRate(1.05f);
                    ttsReady = true;
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) {}
                        @Override public void onDone(String id) { JarvisTvOverlayBar.hideDelayed(2000L); }
                        @Override public void onError(String id) { JarvisTvOverlayBar.hideDelayed(2000L); }
                    });
                }
            });
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        instance = this;
        if (JarvisDeviceIdentity.isPaired(this)) {
            DeviceCommandExecutor.startMesh(this, JarvisDeviceIdentity.getDeviceId(this));
        }
        if (intent != null && "ACTION_WAKE_TV_MIC".equals(intent.getAction())) {
            startOnDemandListening();
        }
        return START_STICKY;
    }

    public static void wakeNow() {
        if (instance != null) {
            instance.startOnDemandListening();
        }
    }

    public static void wakeNow(Context ctx) {
        if (instance != null) {
            instance.startOnDemandListening();
        } else if (ctx != null) {
            Intent i = new Intent(ctx, JarvisVoiceService.class);
            i.setAction("ACTION_WAKE_TV_MIC");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i);
            else ctx.startService(i);
        }
    }

    public static void speak(String text) {
        if (instance != null && text != null && !text.trim().isEmpty()) {
            instance.speakResponse(text, null);
        }
    }

    public static void speakText(String text) {
        speak(text);
    }

    private ComponentName findSystemSpeechRecognizer() {
        try {
            PackageManager pm = getPackageManager();
            List<ResolveInfo> list = pm.queryIntentServices(new Intent(RecognitionService.SERVICE_INTERFACE), 0);
            ComponentName fallback = null;
            for (ResolveInfo ri : list) {
                if (ri.serviceInfo == null) continue;
                String pkg = ri.serviceInfo.packageName;
                if (getPackageName().equals(pkg)) continue; // Ignora stub interno
                ComponentName cn = new ComponentName(pkg, ri.serviceInfo.name);
                if (pkg.contains("google") || pkg.contains("katniss") || pkg.contains("tts")) {
                    return cn;
                }
                if (fallback == null) fallback = cn;
            }
            return fallback;
        } catch (Exception e) {
            return null;
        }
    }

    public void startOnDemandListening() {
        long now = System.currentTimeMillis();
        if (isListening && (now - lastWakeTriggerMs) < 900L) return;
        lastWakeTriggerMs = now;
        mainHandler.post(() -> {
            try {
                if (tts != null) tts.stop();
                destroyRecognizerInternal();

                isListening = true;
                lastPartialText = "";
                JarvisTvOverlayBar.show(this, "listening", "Pode falar...");
                if (MainActivity.liveStatusView != null) {
                    MainActivity.liveStatusView.setText("🎙️ Ouvindo comando na TV...");
                }

                ComponentName engine = findSystemSpeechRecognizer();
                if (engine != null) {
                    speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this, engine);
                } else if (SpeechRecognizer.isRecognitionAvailable(this)) {
                    speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this);
                } else {
                    startAudioFallback();
                    return;
                }

                speechRecognizer.setRecognitionListener(new RecognitionListener() {
                    @Override public void onReadyForSpeech(Bundle params) {
                        JarvisTvOverlayBar.update("listening", "Pode falar...");
                    }
                    @Override public void onBeginningOfSpeech() {}
                    @Override public void onRmsChanged(float rmsdB) {}
                    @Override public void onBufferReceived(byte[] buffer) {}
                    @Override public void onEndOfSpeech() {
                        if (!lastPartialText.isEmpty()) {
                            JarvisTvOverlayBar.update("thinking", lastPartialText);
                        }
                    }

                    @Override
                    public void onPartialResults(Bundle partialResults) {
                        ArrayList<String> list = partialResults != null
                                ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) : null;
                        if (list != null && !list.isEmpty()) {
                            String txt = list.get(0) != null ? list.get(0).trim() : "";
                            if (!txt.isEmpty()) {
                                lastPartialText = txt;
                                JarvisTvOverlayBar.update("listening", txt);
                                if (MainActivity.liveStatusView != null) {
                                    MainActivity.liveStatusView.setText("🎙️ " + txt);
                                }
                            }
                        }
                    }

                    @Override
                    public void onResults(Bundle results) {
                        destroyRecognizerInternal();
                        ArrayList<String> list = results != null
                                ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) : null;
                        String finalTxt = (list != null && !list.isEmpty() && list.get(0) != null)
                                ? list.get(0).trim() : lastPartialText.trim();
                        if (!finalTxt.isEmpty()) {
                            JarvisTvOverlayBar.update("thinking", finalTxt);
                            netPool.execute(() -> dispatchTextToServer(finalTxt));
                        } else {
                            JarvisTvOverlayBar.update("speaking", "Não entendi. Tente novamente.");
                            JarvisTvOverlayBar.hideDelayed(1800L);
                        }
                    }

                    @Override
                    public void onError(int error) {
                        destroyRecognizerInternal();
                        if (lastPartialText.length() >= 2) {
                            String captured = lastPartialText;
                            JarvisTvOverlayBar.update("thinking", captured);
                            netPool.execute(() -> dispatchTextToServer(captured));
                            return;
                        }
                        if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                            JarvisTvOverlayBar.update("speaking", "Não ouvi nada.");
                            JarvisTvOverlayBar.hideDelayed(1800L);
                        } else {
                            // Se o motor nativo da TV estiver bloqueado (ex: katniss desativado), cai no fallback sob demanda
                            startAudioFallback();
                        }
                    }

                    @Override public void onEvent(int eventType, Bundle params) {}
                });

                Intent recIntent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR");
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "pt-BR");
                recIntent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                recIntent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                recIntent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 750L);
                recIntent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 650L);
                speechRecognizer.startListening(recIntent);

                // Garante que o microfone nunca fique aberto se travar (máx 11s)
                listenWatchdog = () -> {
                    if (isListening) {
                        String fallbackTxt = lastPartialText.trim();
                        destroyRecognizerInternal();
                        if (fallbackTxt.length() >= 2) {
                            JarvisTvOverlayBar.update("thinking", fallbackTxt);
                            netPool.execute(() -> dispatchTextToServer(fallbackTxt));
                        } else {
                            JarvisTvOverlayBar.hideNow();
                        }
                    }
                };
                mainHandler.postDelayed(listenWatchdog, 11000L);
            } catch (Exception e) {
                destroyRecognizerInternal();
                startAudioFallback();
            }
        });
    }

    private void destroyRecognizerInternal() {
        isListening = false;
        if (listenWatchdog != null) {
            mainHandler.removeCallbacks(listenWatchdog);
            listenWatchdog = null;
        }
        if (speechRecognizer != null) {
            try { speechRecognizer.stopListening(); } catch (Exception ignored) {}
            try { speechRecognizer.cancel(); } catch (Exception ignored) {}
            try { speechRecognizer.destroy(); } catch (Exception ignored) {}
            speechRecognizer = null;
        }
    }

    // Fallback sob demanda com AGC, detecção de canal mudo (VOICE_RECOGNITION -> MIC) e envio direto a /api/v1/voice/turn
    private void startAudioFallback() {
        JarvisTvOverlayBar.show(this, "listening", "Pode falar (microfone direto)...");
        if (MainActivity.liveStatusView != null) {
            mainHandler.post(() -> MainActivity.liveStatusView.setText("🎙️ Ouvindo (microfone direto)..."));
        }
        netPool.execute(() -> {
            AudioRecord ar = null;
            try {
                int rate = 16000;
                int minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                int bufSz = Math.max(minBuf * 2, 8192);
                int[] sources = new int[]{
                        MediaRecorder.AudioSource.VOICE_RECOGNITION,
                        MediaRecorder.AudioSource.CAMCORDER,
                        MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                        MediaRecorder.AudioSource.MIC,
                        MediaRecorder.AudioSource.DEFAULT
                };

                byte[] capturedPcm = null;
                int bestMaxAbs = 0;

                for (int src : sources) {
                    ar = new AudioRecord(src, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSz);
                    if (ar.getState() != AudioRecord.STATE_INITIALIZED) {
                        ar.release();
                        ar = null;
                        continue;
                    }
                    try {
                        if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(ar.getAudioSessionId()).setEnabled(true);
                        if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(ar.getAudioSessionId()).setEnabled(true);
                        if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(ar.getAudioSessionId()).setEnabled(true);
                    } catch (Exception ignored) {}

                    ar.startRecording();
                    ByteArrayOutputStream pcm = new ByteArrayOutputStream();
                    short[] buf = new short[1600];
                    long start = System.currentTimeMillis();
                    long lastVoice = start;
                    boolean heard = false;
                    int maxAbs = 0;
                    boolean deadChannel = false;

                    while (System.currentTimeMillis() - start < 6500L) {
                        int n = ar.read(buf, 0, buf.length);
                        if (n <= 0) continue;
                        double sum = 0;
                        for (int i = 0; i < n; i++) {
                            int rawAbs = Math.abs(buf[i]);
                            if (rawAbs > maxAbs) maxAbs = rawAbs;
                            double tx = (buf[i] * 3.2) / 30500.0; int v = (int) Math.round(Math.tanh(tx) * 30500.0);
                            sum += (double) v * v;
                            pcm.write(v & 0xFF);
                            pcm.write((v >> 8) & 0xFF);
                        }
                        double rms = Math.sqrt(sum / n);
                        if (rms > 155.0) { heard = true; lastVoice = System.currentTimeMillis(); }
                        // Se após 900ms o canal só entregou zeros digitais, troca para a próxima fonte de áudio
                        if (!heard && maxAbs < 25 && (System.currentTimeMillis() - start) > 900L) {
                            deadChannel = true;
                            break;
                        }
                        if (heard && (System.currentTimeMillis() - lastVoice) > 650L && pcm.size() > 16000) break;
                    }

                    try { ar.stop(); } catch (Exception ignored) {}
                    try { ar.release(); } catch (Exception ignored) {}
                    ar = null;

                    if (maxAbs > bestMaxAbs) bestMaxAbs = maxAbs;
                    if (!deadChannel && pcm.size() >= 12800 && maxAbs >= 35) {
                        capturedPcm = pcm.toByteArray();
                        break;
                    }
                }

                if (capturedPcm == null || bestMaxAbs < 35) {
                    String msg = "Microfone da TV sem áudio (ative o serviço de voz da TV).";
                    JarvisTvOverlayBar.update("speaking", msg);
                    if (MainActivity.liveStatusView != null) {
                        mainHandler.post(() -> MainActivity.liveStatusView.setText("⚠️ " + msg));
                    }
                    JarvisTvOverlayBar.hideDelayed(3500L);
                    return;
                }

                byte[] wav = pcmToWav(amplifyTvPcmAdaptive(capturedPcm), rate);
                JarvisTvOverlayBar.update("thinking", "Processando voz...");
                String b64 = Base64.encodeToString(wav, Base64.NO_WRAP);

                HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/voice/turn").openConnection();
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("x-device-id", JarvisDeviceIdentity.getDeviceId(this));
                c.setRequestProperty("x-device-token", JarvisDeviceIdentity.getDeviceToken(this));
                c.setConnectTimeout(6000);
                c.setReadTimeout(35000);
                c.setDoOutput(true);

                JSONObject req = new JSONObject();
                req.put("audioBase64", b64);
                req.put("mimeType", "audio/wav");
                req.put("requireWakeWord", false);
                req.put("sessionId", "sess_main_admin");
                req.put("deviceId", JarvisDeviceIdentity.getDeviceId(this));
                req.put("deviceToken", JarvisDeviceIdentity.getDeviceToken(this));
                req.put("deviceName", JarvisDeviceIdentity.getCustomName(this));
                req.put("deviceType", "tv");
                req.put("modelInfo", JarvisDeviceIdentity.getModelInfo());

                try (OutputStream os = c.getOutputStream()) {
                    os.write(req.toString().getBytes(StandardCharsets.UTF_8));
                }

                int code = c.getResponseCode();
                java.io.InputStream is = (code >= 200 && code < 300) ? c.getInputStream() : c.getErrorStream();
                Scanner sc = new Scanner(is, "UTF-8").useDelimiter("\\A");
                JSONObject res = new JSONObject(sc.hasNext() ? sc.next() : "{}");
                c.disconnect();

                String transcript = res.optString("transcript", "").trim();
                String reply = res.optString("reply", "").trim();
                String audioB64 = res.optString("audioBase64", "");
                if (!transcript.isEmpty() && MainActivity.liveStatusView != null) {
                    mainHandler.post(() -> MainActivity.liveStatusView.setText("🗣️ " + transcript));
                }
                if (!reply.isEmpty()) {
                    speakResponse(reply, audioB64);
                } else if (res.optBoolean("ignored", false)) {
                    JarvisTvOverlayBar.update("speaking", "Voz não autorizada.");
                    JarvisTvOverlayBar.hideDelayed(2000L);
                } else {
                    JarvisTvOverlayBar.update("speaking", "Não captei sua voz.");
                    JarvisTvOverlayBar.hideDelayed(2000L);
                }
            } catch (Exception e) {
                String errMsg = "Falha de áudio/rede: " + e.getClass().getSimpleName();
                JarvisTvOverlayBar.update("speaking", errMsg);
                if (MainActivity.liveStatusView != null) {
                    mainHandler.post(() -> MainActivity.liveStatusView.setText("❌ " + errMsg));
                }
                JarvisTvOverlayBar.hideDelayed(3000L);
            } finally {
                if (ar != null) {
                    try { ar.stop(); } catch (Exception ignored) {}
                    try { ar.release(); } catch (Exception ignored) {}
                }
            }
        });
    }

    private void dispatchTextToServer(String spokenText) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/webhook/ingress").openConnection();
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json");
            String token = JarvisDeviceIdentity.getDeviceToken(this);
            String devIdHdr = JarvisDeviceIdentity.getDeviceId(this);
            if (devIdHdr != null && !devIdHdr.isEmpty()) c.setRequestProperty("x-device-id", devIdHdr);
            if (token != null && !token.isEmpty()) c.setRequestProperty("x-device-token", token);
            c.setConnectTimeout(6000);
            c.setReadTimeout(25000);
            c.setDoOutput(true);

            JSONObject body = new JSONObject();
            body.put("prompt", spokenText);
            body.put("textPrompt", spokenText);
            body.put("identityToken", "Matheus-Admin");
            body.put("sessionId", "sess_main_admin");
            body.put("deviceId", JarvisDeviceIdentity.getDeviceId(this));
            body.put("deviceToken", JarvisDeviceIdentity.getDeviceToken(this));
            body.put("deviceName", JarvisDeviceIdentity.getCustomName(this));
            body.put("deviceType", "tv");
            body.put("modelInfo", JarvisDeviceIdentity.getModelInfo());
            body.put("wantAudio", true);
            try {
                if (JarvisAccessibilityService.instance != null) {
                    String screenTxt = JarvisAccessibilityService.instance.dumpScreenText();
                    if (screenTxt != null && !screenTxt.isEmpty() && !screenTxt.startsWith("Tela vazia")) {
                        body.put("tvScreenContext", screenTxt.length() > 550 ? screenTxt.substring(0, 550) : screenTxt);
                    }
                }
            } catch (Exception ignored) {}

            try (OutputStream os = c.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }

            Scanner sc = new Scanner(c.getInputStream(), "UTF-8").useDelimiter("\\A");
            JSONObject res = new JSONObject(sc.hasNext() ? sc.next() : "{}");
            c.disconnect();

            JSONObject data = res.optJSONObject("data");
            String reply = data != null
                    ? data.optString("response", res.optString("response", "Pronto."))
                    : res.optString("response", "Pronto.");
            String audioB64 = res.optString("audioBase64", "");
            if (audioB64.isEmpty() && data != null) audioB64 = data.optString("audioBase64", "");

            speakResponse(reply, audioB64);
        } catch (Exception e) {
            JarvisTvOverlayBar.update("speaking", "Sem conexão com o servidor.");
            JarvisTvOverlayBar.hideDelayed(2500L);
        }
    }

    private void speakResponse(String reply, String audioB64) {
        String clean = reply != null ? reply.replaceAll("[*_`#]", "").trim() : "Pronto.";
        JarvisTvOverlayBar.show(this, "speaking", clean);
        if (MainActivity.liveStatusView != null) {
            mainHandler.post(() -> MainActivity.liveStatusView.setText("🟢 " + clean));
        }

        if (audioB64 != null && audioB64.length() > 100) {
            mainHandler.post(() -> {
                try {
                    byte[] bytes = Base64.decode(audioB64, Base64.DEFAULT);
                    File tmp = File.createTempFile("jtv_", ".mp3", getCacheDir());
                    try (FileOutputStream fos = new FileOutputStream(tmp)) { fos.write(bytes); }
                    MediaPlayer mp = new MediaPlayer();
                    mp.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build());
                    mp.setDataSource(tmp.getAbsolutePath());
                    mp.setOnCompletionListener(p -> {
                        try { p.release(); } catch (Exception ignored) {}
                        tmp.delete();
                        JarvisTvOverlayBar.hideDelayed(2000L);
                    });
                    mp.setOnErrorListener((p, w, e) -> {
                        try { p.release(); } catch (Exception ignored) {}
                        tmp.delete();
                        if (ttsReady && tts != null) tts.speak(clean, TextToSpeech.QUEUE_FLUSH, null, UUID.randomUUID().toString());
                        else JarvisTvOverlayBar.hideDelayed(2000L);
                        return true;
                    });
                    mp.prepare();
                    mp.start();
                } catch (Exception ignored) {
                    if (ttsReady && tts != null) tts.speak(clean, TextToSpeech.QUEUE_FLUSH, null, UUID.randomUUID().toString());
                    else JarvisTvOverlayBar.hideDelayed(2500L);
                }
            });
            return;
        }

        if (ttsReady && tts != null) {
            tts.speak(clean, TextToSpeech.QUEUE_FLUSH, null, UUID.randomUUID().toString());
        } else {
            JarvisTvOverlayBar.hideDelayed(4000L);
        }
    }

    private byte[] amplifyTvPcmAdaptive(byte[] pcm) {
        if (pcm == null || pcm.length < 4) return pcm;
        long sumSq = 0L;
        int active = 0;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            int sv = (short) ((pcm[i] & 0xFF) | (pcm[i + 1] << 8));
            if (Math.abs(sv) > 100) { sumSq += (long) sv * sv; active++; }
        }
        double rms = active > 30 ? Math.sqrt((double) sumSq / active) : 0.0;
        if (rms < 35.0) return pcm;
        double gain = Math.max(1.0, Math.min(5.5, 6200.0 / rms));
        if (gain <= 1.08) return pcm;
        byte[] out = new byte[pcm.length];
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            short sv = (short) ((pcm[i] & 0xFF) | (pcm[i + 1] << 8));
            double x = (sv * gain) / 30500.0;
            int v = (int) Math.round(Math.tanh(x) * 30500.0);
            if (v > 32767) v = 32767;
            else if (v < -32768) v = -32768;
            out[i] = (byte) (v & 0xFF);
            out[i + 1] = (byte) ((v >> 8) & 0xFF);
        }
        return out;
    }

    private byte[] pcmToWav(byte[] pcm, int rate) {
        int len = pcm.length;
        int total = len + 36;
        int byteRate = rate * 2;
        byte[] h = new byte[44];
        h[0]='R'; h[1]='I'; h[2]='F'; h[3]='F';
        h[4]=(byte)(total&0xff); h[5]=(byte)((total>>8)&0xff); h[6]=(byte)((total>>16)&0xff); h[7]=(byte)((total>>24)&0xff);
        h[8]='W'; h[9]='A'; h[10]='V'; h[11]='E'; h[12]='f'; h[13]='m'; h[14]='t'; h[15]=' ';
        h[16]=16; h[20]=1; h[22]=1;
        h[24]=(byte)(rate&0xff); h[25]=(byte)((rate>>8)&0xff); h[26]=(byte)((rate>>16)&0xff); h[27]=(byte)((rate>>24)&0xff);
        h[28]=(byte)(byteRate&0xff); h[29]=(byte)((byteRate>>8)&0xff); h[30]=(byte)((byteRate>>16)&0xff); h[31]=(byte)((byteRate>>24)&0xff);
        h[32]=2; h[34]=16; h[36]='d'; h[37]='a'; h[38]='t'; h[39]='a';
        h[40]=(byte)(len&0xff); h[41]=(byte)((len>>8)&0xff); h[42]=(byte)((len>>16)&0xff); h[43]=(byte)((len>>24)&0xff);
        byte[] out = new byte[44 + len];
        System.arraycopy(h, 0, out, 0, 44);
        System.arraycopy(pcm, 0, out, 44, len);
        return out;
    }

    @Override
    public void onDestroy() {
        JarvisLocationTracker.stopPeriodic();
        destroyRecognizerInternal();
        JarvisTvOverlayBar.hideNow();
        if (tts != null) {
            try { tts.stop(); tts.shutdown(); } catch (Exception ignored) {}
        }
        instance = null;
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
