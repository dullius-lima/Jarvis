package com.matheus.jarvis;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    public static volatile boolean isAppInForeground = false;
    public static volatile TextView liveStatusView;
    public static volatile TextView bioStatusView;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static boolean bgSensorAskedOnce = false;
    private boolean permsRequestedOnce = false;
    private boolean forceTokenScreen = false;

    public static void updateStatus(String msg) {
        if (msg == null) return;
        MAIN.post(() -> {
            TextView tv = liveStatusView;
            if (tv != null) tv.setText(msg);
        });
    }

    public static void updateBio(String msg) {
        if (msg == null) return;
        MAIN.post(() -> {
            TextView tv = bioStatusView;
            if (tv != null) tv.setText(msg);
        });
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        boolean fromAssist = getIntent() != null && getIntent().getBooleanExtra("from_assist", false);
        renderUI(fromAssist);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        boolean fromAssist = intent != null && intent.getBooleanExtra("from_assist", false);
        if (!JarvisDeviceIdentity.isPaired(this)) {
            forceTokenScreen = true;
            renderUI(false);
            return;
        }
        if (fromAssist) {
            updateStatus("🎙️ Fale agora...");
        } else {
            updateStatus("🟢 Pronto (use o botão)");
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        isAppInForeground = true;
        // Nunca solicitar permissões em onResume() para evitar loop de diálogo/foco no Wear OS
        if (JarvisDeviceIdentity.isPaired(this) && !forceTokenScreen) {
            JarvisLocationTracker.startPeriodic(this);
        }
    }

    @Override
    protected void onPause() {
        isAppInForeground = false;
        super.onPause();
    }

    private void renderUI(boolean fromAssist) {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.BLACK);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.BLACK);
        int padH = dp(24);
        int padV = dp(30);
        root.setPadding(padH, padV, padH, padV + dp(12));

        boolean paired = JarvisDeviceIdentity.isPaired(this);
        if (!paired || forceTokenScreen) {
            TextView title = new TextView(this);
            title.setText("🔐 VINCULAR RELÓGIO");
            title.setTextColor(Color.parseColor("#FBBF24"));
            title.setTextSize(13f);
            title.setGravity(Gravity.CENTER);
            title.setPadding(0, 0, 0, dp(8));
            root.addView(title);

            EditText codeBox = new EditText(this);
            codeBox.setHint("JRV-XXXX-XXXX");
            codeBox.setHintTextColor(Color.parseColor("#64748B"));
            codeBox.setTextColor(Color.parseColor("#22D3EE"));
            codeBox.setTextSize(13f);
            codeBox.setGravity(Gravity.CENTER);
            codeBox.setSingleLine(true);
            codeBox.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
            codeBox.setPadding(dp(10), dp(8), dp(10), dp(8));
            GradientDrawable inBg = new GradientDrawable();
            inBg.setColor(Color.parseColor("#0F172A"));
            inBg.setCornerRadius(dp(10));
            inBg.setStroke(2, Color.parseColor("#38BDF8"));
            codeBox.setBackground(inBg);
            LinearLayout.LayoutParams inputLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            inputLp.setMargins(0, 0, 0, dp(8));
            root.addView(codeBox, inputLp);

            liveStatusView = new TextView(this);
            liveStatusView.setText("Código da aba Dispositivos");
            liveStatusView.setTextColor(Color.parseColor("#94A3B8"));
            liveStatusView.setTextSize(10.5f);
            liveStatusView.setGravity(Gravity.CENTER);
            liveStatusView.setPadding(0, 0, 0, dp(8));
            root.addView(liveStatusView);

            Button btnPair = new Button(this);
            btnPair.setText("✅ ATIVAR");
            btnPair.setTextColor(Color.BLACK);
            btnPair.setTextSize(12f);
            btnPair.setBackgroundColor(Color.parseColor("#22D3EE"));
            btnPair.setOnClickListener(v -> {
                String c = codeBox.getText().toString().trim();
                liveStatusView.setText("⏳ Validando...");
                new Thread(() -> {
                    String r = JarvisDeviceIdentity.pairWithCode(this, c);
                    runOnUiThread(() -> {
                        if (r.startsWith("OK:")) {
                            forceTokenScreen = false;
                            permsRequestedOnce = false;
                            renderUI(false);
                        } else {
                            liveStatusView.setTextColor(Color.parseColor("#F87171"));
                            liveStatusView.setText("❌ " + r);
                        }
                    });
                }).start();
            });
            root.addView(btnPair, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            if (paired) {
                TextView btnBack = new TextView(this);
                btnBack.setText("↩️ Voltar");
                btnBack.setTextColor(Color.parseColor("#94A3B8"));
                btnBack.setTextSize(11f);
                btnBack.setGravity(Gravity.CENTER);
                btnBack.setPadding(dp(8), dp(10), dp(8), dp(4));
                btnBack.setOnClickListener(v -> {
                    forceTokenScreen = false;
                    renderUI(false);
                });
                root.addView(btnBack);
            }

            scroll.addView(root);
            setContentView(scroll);
            return;
        }

        GradientDrawable ring = new GradientDrawable();
        ring.setShape(GradientDrawable.OVAL);
        ring.setColor(Color.parseColor("#081226"));
        ring.setStroke(6, Color.parseColor("#22D3EE"));

        TextView orb = new TextView(this);
        orb.setText("🎙️\nJARVIS");
        orb.setTextColor(Color.parseColor("#38BDF8"));
        orb.setTextSize(15f);
        orb.setGravity(Gravity.CENTER);
        orb.setBackground(ring);
        int sz = dp(104);
        root.addView(orb, new LinearLayout.LayoutParams(sz, sz));

        liveStatusView = new TextView(this);
        liveStatusView.setText(fromAssist ? "🎙️ Fale agora..." : "🟢 " + JarvisDeviceIdentity.getCustomName(this));
        liveStatusView.setTextColor(Color.parseColor("#34D399"));
        liveStatusView.setTextSize(11f);
        liveStatusView.setGravity(Gravity.CENTER);
        liveStatusView.setPadding(dp(4), dp(8), dp(4), dp(2));
        root.addView(liveStatusView);

        bioStatusView = new TextView(this);
        bioStatusView.setText("💓 Sinais automáticos ativos");
        bioStatusView.setTextColor(Color.parseColor("#38BDF8"));
        bioStatusView.setTextSize(10f);
        bioStatusView.setGravity(Gravity.CENTER);
        bioStatusView.setPadding(dp(4), dp(2), dp(4), dp(6));
        root.addView(bioStatusView);

        Button btnBio = new Button(this);
        btnBio.setText("💓 Medir Agora");
        btnBio.setTextSize(10.5f);
        btnBio.setTextColor(Color.parseColor("#E0F2FE"));
        btnBio.setBackgroundColor(Color.parseColor("#1E293B"));
        btnBio.setOnClickListener(v -> {
            if (!hasSensorPerms()) {
                permsRequestedOnce = false;
                ensurePermissionsAndServices(false);
            } else {
                updateBio("💓 Lendo sensores...");
                JarvisLocationTracker.startPeriodic(this);
                JarvisLocationTracker.syncSensorsNow(this);
            }
        });
        LinearLayout.LayoutParams bioLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        bioLp.setMargins(0, dp(2), 0, dp(6));
        root.addView(btnBio, bioLp);

        TextView btnChangeTok = new TextView(this);
        btnChangeTok.setText("🔑 Trocar Chave");
        btnChangeTok.setTextColor(Color.parseColor("#94A3B8"));
        btnChangeTok.setTextSize(10f);
        btnChangeTok.setGravity(Gravity.CENTER);
        btnChangeTok.setPadding(dp(8), dp(4), dp(8), dp(4));
        btnChangeTok.setOnClickListener(v -> {
            forceTokenScreen = true;
            renderUI(false);
        });
        root.addView(btnChangeTok);

        scroll.addView(root);
        setContentView(scroll);

        orb.setOnClickListener(v -> triggerWatchVoice());
        ensurePermissionsAndServices(false);
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private boolean hasMicPerm() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasSensorPerms() {
        boolean hr = ContextCompat.checkSelfPermission(this, Manifest.permission.BODY_SENSORS) == PackageManager.PERMISSION_GRANTED;
        boolean act = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                || ContextCompat.checkSelfPermission(this, Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED;
        return hr && act;
    }

    private void ensurePermissionsAndServices(boolean wakeMicNow) {
        List<String> missing = new ArrayList<>();
        if (!hasMicPerm()) missing.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 36) {
            if (ContextCompat.checkSelfPermission(this, "android.permission.health.READ_HEART_RATE") != PackageManager.PERMISSION_GRANTED) missing.add("android.permission.health.READ_HEART_RATE");
        } else if (ContextCompat.checkSelfPermission(this, Manifest.permission.BODY_SENSORS) != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.BODY_SENSORS);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && ContextCompat.checkSelfPermission(this, Manifest.permission.ACTIVITY_RECOGNITION) != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.ACTIVITY_RECOGNITION);
        }
        if (Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.POST_NOTIFICATIONS);
        }

        if (!missing.isEmpty() && !permsRequestedOnce) {
            permsRequestedOnce = true;
            ActivityCompat.requestPermissions(this, missing.toArray(new String[0]), 301);
            return;
        }

        // Pede BODY_SENSORS_BACKGROUND no máximo 1 vez por execução, somente se BODY_SENSORS já foi liberado
        if (Build.VERSION.SDK_INT >= 33
                && !bgSensorAskedOnce
                && ContextCompat.checkSelfPermission(this, Manifest.permission.BODY_SENSORS) == PackageManager.PERMISSION_GRANTED
                && ContextCompat.checkSelfPermission(this, Manifest.permission.BODY_SENSORS_BACKGROUND) != PackageManager.PERMISSION_GRANTED) {
            bgSensorAskedOnce = true;
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.BODY_SENSORS_BACKGROUND}, 302);
        }

        JarvisLocationTracker.startPeriodic(this);

        if (wakeMicNow && hasMicPerm()) {
            triggerWatchVoice();
        } else if (hasMicPerm()) {
            Intent i = new Intent(this, JarvisVoiceService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(i);
            else startService(i);
            JarvisLocationTracker.syncSensorsNow(this);
        } else {
            updateStatus("⚠️ Libere o Microfone");
        }
    }

    @Override
    public void onRequestPermissionsResult(int rc, String[] p, int[] g) {
        super.onRequestPermissionsResult(rc, p, g);
        if (!JarvisDeviceIdentity.isPaired(this)) return;
        if (rc == 301) {
            JarvisLocationTracker.startPeriodic(this);
            if (hasMicPerm()) {
                updateStatus("🟢 Pronto (use o botão)");
            } else {
                updateStatus("⚠️ Permita o Microfone");
            }
        }
    }

    private void triggerWatchVoice() {
        if (!JarvisDeviceIdentity.isPaired(this)) {
            forceTokenScreen = true;
            renderUI(false);
            return;
        }
        if (!hasMicPerm()) {
            permsRequestedOnce = false;
            ensurePermissionsAndServices(true);
            return;
        }
        Intent i = new Intent(this, JarvisVoiceService.class);
        i.setAction("ACTION_WAKE_NOW");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(i);
        else startService(i);
        updateStatus("🎙️ Fale agora...");
    }
}
