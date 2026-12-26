package com.matheus.jarvis;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.service.voice.VoiceInteractionSession;
import android.service.voice.VoiceInteractionSessionService;
import androidx.core.content.ContextCompat;

public class JarvisVoiceInteractionSessionService extends VoiceInteractionSessionService {
    @Override
    public VoiceInteractionSession onNewSession(Bundle args) {
        final Context ctx = JarvisVoiceInteractionSessionService.this;
        return new VoiceInteractionSession(ctx) {
            @Override
            public void onShow(Bundle args, int showFlags) {
                super.onShow(args, showFlags);
                try {
                    boolean paired = JarvisDeviceIdentity.isPaired(ctx);
                    boolean hasMic = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;

                    if (!paired || !hasMic) {
                        Intent ui = new Intent(ctx, MainActivity.class);
                        ui.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                        ctx.startActivity(ui);
                    } else {
                        Intent svc = new Intent(ctx, JarvisVoiceService.class);
                        svc.setAction("ACTION_WAKE_NOW");
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(svc);
                        else ctx.startService(svc);

                        Intent ui = new Intent(ctx, MainActivity.class);
                        ui.putExtra("from_assist", true);
                        ui.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                        ctx.startActivity(ui);
                    }
                } catch (Exception ignored) {}
                hide();
            }
        };
    }
}
