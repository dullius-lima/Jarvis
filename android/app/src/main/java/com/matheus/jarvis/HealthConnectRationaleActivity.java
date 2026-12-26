package com.matheus.jarvis;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class HealthConnectRationaleActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#060B14"));
        root.setPadding(64, 64, 64, 64);

        TextView title = new TextView(this);
        title.setText("🌐 JARVIS • Health Connect Universal");
        title.setTextColor(Color.parseColor("#38BDF8"));
        title.setTextSize(20f);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        TextView desc = new TextView(this);
        desc.setText("\nO JARVIS lê seus sinais vitais (BPM, HRV, SpO2, Sono, Passos, Calorias, Pressão, Glicemia, Temperatura e Peso) exclusivamente para salvar no seu servidor privado e Bio-Monitor com custo zero de tokens.\n\nFunciona com Samsung Health, Galaxy Watch, Galaxy Ring, Oura, Garmin e qualquer outro dispositivo conectado ao Health Connect.\n");
        desc.setTextColor(Color.parseColor("#CBD5E1"));
        desc.setTextSize(14f);
        desc.setGravity(Gravity.CENTER);
        root.addView(desc);

        Button btnOpen = new Button(this);
        btnOpen.setText("🔓 Abrir Permissões do Health Connect");
        btnOpen.setBackgroundColor(Color.parseColor("#0284C7"));
        btnOpen.setTextColor(Color.WHITE);
        btnOpen.setOnClickListener(v -> {
            JarvisHealthConnectBridge.openPermissionsScreen(this);
            finish();
        });
        root.addView(btnOpen);

        Button btnClose = new Button(this);
        btnClose.setText("Fechar");
        btnClose.setBackgroundColor(Color.parseColor("#1E293B"));
        btnClose.setTextColor(Color.parseColor("#E2E8F0"));
        btnClose.setOnClickListener(v -> finish());
        root.addView(btnClose);

        setContentView(root);
    }
}
