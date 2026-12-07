package com.matheus.jarvis;

import android.Manifest;
import android.app.Activity;
import android.app.role.RoleManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.view.KeyEvent;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

public class MainActivity extends Activity {
    public static volatile boolean isAppInForeground = false;
    public static volatile TextView liveStatusView;
    private boolean showTokenEditor = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        renderTvUi();
        requestPermissionsAndStart();
        handleAssistIntent(getIntent());
    }

    private void renderTvUi() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor("#060B14"));

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(64, 40, 64, 40);

        TextView title = new TextView(this);
        title.setText("JARVIS TV • CONTROLE TOTAL");
        title.setTextColor(Color.parseColor("#38BDF8"));
        title.setTextSize(22f);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        boolean paired = JarvisDeviceIdentity.isPaired(this);
        liveStatusView = new TextView(this);
        liveStatusView.setText(paired
                ? "🟢 Conectado como: " + JarvisDeviceIdentity.getCustomName(this) + " • Use o botão do comando ou diga 'Jarvis'"
                : "🔐 Sem chave vinculada • Insira o código JRV-XXXX-XXXX da aba Dispositivos");
        liveStatusView.setTextColor(Color.parseColor(paired ? "#34D399" : "#FBBF24"));
        liveStatusView.setTextSize(14.5f);
        liveStatusView.setGravity(Gravity.CENTER);
        liveStatusView.setPadding(0, 12, 0, 26);
        root.addView(liveStatusView);

        if (!paired || showTokenEditor) {
            EditText codeBox = new EditText(this);
            codeBox.setHint("Código Ex: JRV-4829-K7P2");
            codeBox.setHintTextColor(Color.parseColor("#64748B"));
            codeBox.setTextColor(Color.parseColor("#22D3EE"));
            codeBox.setTextSize(17f);
            codeBox.setGravity(Gravity.CENTER);
            codeBox.setSingleLine(true);
            codeBox.setPadding(24, 18, 24, 18);
            GradientDrawable inBg = new GradientDrawable();
            inBg.setColor(Color.parseColor("#0F172A"));
            inBg.setCornerRadius(14f);
            inBg.setStroke(2, Color.parseColor("#38BDF8"));
            codeBox.setBackground(inBg);
            root.addView(codeBox, btnLp());

            Button btnPair = makeBtn("✅  VINCULAR E MANTER CONECTADO", "#059669");
            btnPair.setOnClickListener(v -> {
                String code = codeBox.getText().toString().trim();
                liveStatusView.setText("⏳ A validar código no servidor...");
                new Thread(() -> {
                    String res = JarvisDeviceIdentity.pairWithCode(this, code);
                    runOnUiThread(() -> {
                        if (res.startsWith("OK:")) {
                            showTokenEditor = false;
                            startTvServices();
                            renderTvUi();
                        } else {
                            liveStatusView.setTextColor(Color.parseColor("#F87171"));
                            liveStatusView.setText("❌ " + res);
                        }
                    });
                }).start();
            });
            root.addView(btnPair, btnLp());
            codeBox.requestFocus();
        } else {
            Button btnTalk = makeBtn("🎙️  FALAR COM O JARVIS AGORA", "#0284C7");
            btnTalk.setOnClickListener(v -> {
                startTvServices();
                triggerWakeSafe();
                liveStatusView.setText("🎙️ A ouvir comando na TV...");
            });
            root.addView(btnTalk, btnLp());
            btnTalk.requestFocus();
        }

        Button btnAcc = makeBtn("♿  ATIVAR CONTROLO TOTAL DA TV (ACESSIBILIDADE)", "#1E293B");
        btnAcc.setOnClickListener(v -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        root.addView(btnAcc, btnLp());

        Button btnAssist = makeBtn("🤖  DEFINIR COMO ASSISTENTE PADRÃO", "#1E293B");
        btnAssist.setOnClickListener(v -> requestAssistantRole());
        root.addView(btnAssist, btnLp());

        if (paired) {
            Button btnChangeKey = makeBtn(showTokenEditor ? "↩️  FECHAR CAMPO DE CHAVE" : "🔑  ALTERAR CHAVE / TOKEN DA TV", "#0F172A");
            btnChangeKey.setOnClickListener(v -> {
                showTokenEditor = !showTokenEditor;
                renderTvUi();
            });
            root.addView(btnChangeKey, btnLp());
        }

        scroll.addView(root);
        setContentView(scroll);
    }

    private void requestAssistantRole() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                RoleManager rm = getSystemService(RoleManager.class);
                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_ASSISTANT) && !rm.isRoleHeld(RoleManager.ROLE_ASSISTANT)) {
                    startActivityForResult(rm.createRequestRoleIntent(RoleManager.ROLE_ASSISTANT), 2002);
                    return;
                }
            }
        } catch (Exception ignored) {}
        try {
            startActivity(new Intent(Settings.ACTION_VOICE_INPUT_SETTINGS));
        } catch (Exception e) {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleAssistIntent(intent);
    }

    private void handleAssistIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_ASSIST.equals(action) || Intent.ACTION_VOICE_COMMAND.equals(action)) {
            startTvServices();
            triggerWakeSafe();
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOICE_ASSIST || keyCode == KeyEvent.KEYCODE_ASSIST || keyCode == KeyEvent.KEYCODE_SEARCH) {
            startTvServices();
            triggerWakeSafe();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    private void triggerWakeSafe() {
        try {
            JarvisVoiceService.class.getMethod("wakeNow").invoke(null);
        } catch (Exception ignored) {}
    }

    private Button makeBtn(String text, String hexBg) {
        Button b = new Button(this);
        b.setText(text);
        b.setTextColor(Color.WHITE);
        b.setTextSize(15f);
        b.setFocusable(true);
        b.setFocusableInTouchMode(true);
        GradientDrawable g = new GradientDrawable();
        g.setColor(Color.parseColor(hexBg));
        g.setCornerRadius(16f);
        g.setStroke(2, Color.parseColor("#38BDF8"));
        b.setBackground(g);
        b.setPadding(32, 18, 32, 18);
        return b;
    }

    private LinearLayout.LayoutParams btnLp() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(720, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 10, 0, 10);
        return lp;
    }

    private void requestPermissionsAndStart() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{
                    Manifest.permission.RECORD_AUDIO,
                    Manifest.permission.POST_NOTIFICATIONS
            }, 201);
        } else {
            startTvServices();
        }
    }

    @Override
    public void onRequestPermissionsResult(int rc, String[] p, int[] g) {
        super.onRequestPermissionsResult(rc, p, g);
        startTvServices();
    }

    private void startTvServices() {
        if (JarvisDeviceIdentity.isPaired(this)) {
            DeviceCommandExecutor.forceReconnect(this);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            Intent i = new Intent(this, JarvisVoiceService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(i);
            else startService(i);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
            } catch (Exception ignored) {}
        }
    }

    @Override protected void onResume() { super.onResume(); isAppInForeground = true; }
    @Override protected void onPause() { isAppInForeground = false; super.onPause(); }
}
