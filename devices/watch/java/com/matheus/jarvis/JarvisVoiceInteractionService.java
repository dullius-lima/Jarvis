package com.matheus.jarvis;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.service.voice.VoiceInteractionService;
import androidx.core.content.ContextCompat;

public class JarvisVoiceInteractionService extends VoiceInteractionService {
    @Override
    public void onReady() {
        super.onReady();
        try {
            if (JarvisDeviceIdentity.isPaired(this)
                    && ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                Intent svc = new Intent(this, JarvisVoiceService.class);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(svc);
                else startService(svc);
            }
        } catch (Exception ignored) {}
    }
}
