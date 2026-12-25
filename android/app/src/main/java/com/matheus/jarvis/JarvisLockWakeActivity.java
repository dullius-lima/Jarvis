package com.matheus.jarvis;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.os.*;
import android.util.TypedValue;
import android.view.*;
import android.widget.*;

public class JarvisLockWakeActivity extends Activity {
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static volatile JarvisLockWakeActivity activeInstance;
    private static volatile String pendingStatus = "Ouvindo...";
    private TextView statusView;

    private int dp(int v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics())); }

    @SuppressWarnings("deprecation")
    public static void showIfScreenOffOrLocked(Context ctx, String statusText) {
        if (ctx == null) return;
        PowerManager pmPre = (PowerManager) ctx.getApplicationContext().getSystemService(Context.POWER_SERVICE);
        if (pmPre != null && !pmPre.isInteractive()) SensitiveAppGuard.clearOnScreenOff();
        if (SensitiveAppGuard.isProtectedNow()) return;
        final Context app = ctx.getApplicationContext();
        final String st = (statusText != null && !statusText.trim().isEmpty()) ? statusText.trim() : "Ouvindo...";
        pendingStatus = st;
        PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
        KeyguardManager km = (KeyguardManager) app.getSystemService(Context.KEYGUARD_SERVICE);
        boolean screenOn = (pm == null || pm.isInteractive());
        boolean locked = (km != null && km.isKeyguardLocked());
        if (activeInstance != null) { updateStatusIfVisible(st); return; }
        if (screenOn && !locked) return;
        try {
            if (pm != null && !screenOn) pm.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP, "jarvis:lock_orb").acquire(9000L);
        } catch (Exception ignored) {}
        mainHandler.post(() -> {
            try {
                Intent i = new Intent(app, JarvisLockWakeActivity.class).putExtra("status", st)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
                try {
                    NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
                    if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        NotificationChannel ch = new NotificationChannel("jarvis_wake_orb", "JARVIS Ativação Tela", NotificationManager.IMPORTANCE_HIGH);
                        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                        ch.setSound(null, null);
                        nm.createNotificationChannel(ch);
                        PendingIntent fsi = PendingIntent.getActivity(app, 7799, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                        Notification wn = new androidx.core.app.NotificationCompat.Builder(app, "jarvis_wake_orb")
                            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                            .setContentTitle("J.A.R.V.I.S.")
                            .setContentText(st)
                            .setPriority(androidx.core.app.NotificationCompat.PRIORITY_MAX)
                            .setCategory(androidx.core.app.NotificationCompat.CATEGORY_CALL)
                            .setFullScreenIntent(fsi, true)
                            .setAutoCancel(true)
                            .setTimeoutAfter(9000L)
                            .build();
                        nm.notify(7799, wn);
                    }
                } catch (Exception ignored) {}
                app.startActivity(i);
            } catch (Exception ignored) {}
        });
    }

    public static void updateStatusIfVisible(String statusText) {
        if (statusText == null) return;
        pendingStatus = statusText;
        mainHandler.post(() -> { if (activeInstance != null && activeInstance.statusView != null) activeInstance.statusView.setText("J.A.R.V.I.S. • " + statusText.toUpperCase()); });
    }

    public static void dismissIfOpen() {
        mainHandler.post(() -> { if (activeInstance != null && !activeInstance.isFinishing()) { try { ((NotificationManager) activeInstance.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(7799); } catch (Exception ignored) {} activeInstance.finish(); } });
    }
    @SuppressWarnings("deprecation")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeInstance = this;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) { setShowWhenLocked(true); setTurnScreenOn(true); }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#D6030814"));
        root.setOnClickListener(v -> { if (JarvisVoiceService.instance != null) JarvisVoiceService.instance.stopSpeakingNow(); finish(); });

        View orb = new CenterOrb3DView(this);
        orb.setOnClickListener(v -> { if (JarvisVoiceService.instance != null) JarvisVoiceService.wakeNow(); });
        root.addView(orb, new LinearLayout.LayoutParams(dp(180), dp(180)));

        statusView = new TextView(this);
        String st = getIntent() != null ? getIntent().getStringExtra("status") : pendingStatus;
        statusView.setText("J.A.R.V.I.S. • " + ((st == null || st.trim().isEmpty()) ? pendingStatus : st).toUpperCase());
        statusView.setTextColor(Color.parseColor("#BAE6FD"));
        statusView.setTextSize(13f);
        statusView.setTypeface(Typeface.DEFAULT_BOLD);
        statusView.setLetterSpacing(0.16f);
        statusView.setGravity(Gravity.CENTER);
        statusView.setPadding(dp(16), dp(22), dp(16), dp(8));
        root.addView(statusView);
        setContentView(root);
    }

    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); String st = intent != null ? intent.getStringExtra("status") : null; if (st != null && !st.trim().isEmpty()) updateStatusIfVisible(st); }
    @Override protected void onDestroy() { if (activeInstance == this) activeInstance = null; super.onDestroy(); }

    private static class CenterOrb3DView extends View {
        private final Paint pHalo = new Paint(Paint.ANTI_ALIAS_FLAG), pBg = new Paint(Paint.ANTI_ALIAS_FLAG), pRing = new Paint(Paint.ANTI_ALIAS_FLAG), pDot = new Paint(Paint.ANTI_ALIAS_FLAG), pCore = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF oval = new RectF();
        private float angle = 0f;
        public CenterOrb3DView(Context c) { super(c); pHalo.setStyle(Paint.Style.STROKE); pBg.setStyle(Paint.Style.FILL); pBg.setColor(Color.parseColor("#F0050C1B")); pRing.setStyle(Paint.Style.STROKE); pDot.setStyle(Paint.Style.FILL); pCore.setStyle(Paint.Style.FILL); }
        @Override protected void onDraw(Canvas canvas) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f, r = Math.min(cx, cy) - 18f;
            float pulse = 0.5f + 0.5f * (float) Math.sin(angle * 3.0f);
            pHalo.setColor(Color.parseColor("#22D3EE")); pHalo.setStrokeWidth(4f + pulse * 6f); pHalo.setAlpha((int)(75 + pulse * 140));
            canvas.drawCircle(cx, cy, r + 6f + pulse * 4f, pHalo);
            canvas.drawCircle(cx, cy, r, pBg);
            pRing.setStrokeWidth(3.5f); pRing.setColor(Color.parseColor("#38BDF8")); pRing.setAlpha(240);
            canvas.drawCircle(cx, cy, r - 2f, pRing);
            float[] tilts = {24f, -38f, 78f};
            for (int t = 0; t < 3; t++) {
                canvas.save(); canvas.rotate(tilts[t] + angle * (t == 1 ? -30f : 38f), cx, cy);
                pRing.setStrokeWidth(2.4f); pRing.setColor(Color.parseColor("#67E8F9")); pRing.setAlpha(175);
                float rx = r * (0.85f - t * 0.04f), ry = r * (0.28f + 0.12f * (float) Math.sin(angle * 2f + t));
                oval.set(cx - rx, cy - ry, cx + rx, cy + ry); canvas.drawOval(oval, pRing); canvas.restore();
            }
            float sr = r * 0.60f; double g = Math.PI * (3.0 - Math.sqrt(5.0));
            for (int i = 0; i < 56; i++) {
                double yn = 1.0 - (i / 55.0) * 2.0, ry2 = Math.sqrt(Math.max(0.0, 1.0 - yn * yn)), th = g * i + angle;
                float px = cx + (float)(Math.cos(th) * ry2 * sr), py = cy + (float)(yn * sr), dep = (float)((Math.sin(th) * ry2 + 1.0) / 2.0);
                pDot.setColor(dep > 0.7f ? Color.parseColor("#E0F2FE") : Color.parseColor("#38BDF8")); pDot.setAlpha((int)(75 + dep * 180));
                canvas.drawCircle(px, py, 2.2f + dep * 3.0f, pDot);
            }
            pCore.setColor(Color.parseColor("#22D3EE")); pCore.setAlpha(155); canvas.drawCircle(cx, cy, r * (0.26f + pulse * 0.05f), pCore);
            pCore.setColor(Color.parseColor("#E0F2FE")); pCore.setAlpha(245); canvas.drawCircle(cx, cy, r * (0.15f + pulse * 0.03f), pCore);
            angle += 0.075f; if (angle > 628f) angle = 0f;
            if (isAttachedToWindow()) postInvalidateDelayed(33L);
        }
    }
}
