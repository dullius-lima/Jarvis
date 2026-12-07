package com.matheus.jarvis;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

public class JarvisTvOverlayBar {
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static WindowManager wm;
    private static LinearLayout barRoot;
    private static TvOrb3DView orbView;
    private static TextView statusLabel;
    private static TextView liveTextView;
    private static GradientDrawable barBg;
    private static Runnable pendingHide;

    private static int dp(Context ctx, int v) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, v, ctx.getResources().getDisplayMetrics()));
    }

    public static void show(Context ctx, String state, String text) {
        final Context appCtx = ctx.getApplicationContext();
        mainHandler.post(() -> {
            try {
                cancelPendingHide();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(appCtx)) {
                    return;
                }
                if (barRoot == null) {
                    wm = (WindowManager) appCtx.getSystemService(Context.WINDOW_SERVICE);

                    barRoot = new LinearLayout(appCtx);
                    barRoot.setOrientation(LinearLayout.HORIZONTAL);
                    barRoot.setGravity(Gravity.CENTER_VERTICAL);
                    barRoot.setPadding(dp(appCtx, 20), dp(appCtx, 14), dp(appCtx, 28), dp(appCtx, 14));

                    barBg = new GradientDrawable();
                    barBg.setColor(Color.parseColor("#EB080E1A"));
                    barBg.setCornerRadius(dp(appCtx, 42));
                    barBg.setStroke(dp(appCtx, 2), Color.parseColor("#EAB308"));
                    barRoot.setBackground(barBg);

                    // Mesmo Globo 3D orbital dourado do celular
                    orbView = new TvOrb3DView(appCtx);
                    int orbSize = dp(appCtx, 66);
                    LinearLayout.LayoutParams orbLp = new LinearLayout.LayoutParams(orbSize, orbSize);
                    orbLp.rightMargin = dp(appCtx, 18);
                    barRoot.addView(orbView, orbLp);

                    // Coluna de texto digitado ao vivo logo à frente do globo
                    LinearLayout textCol = new LinearLayout(appCtx);
                    textCol.setOrientation(LinearLayout.VERTICAL);
                    textCol.setGravity(Gravity.CENTER_VERTICAL);

                    statusLabel = new TextView(appCtx);
                    statusLabel.setTextSize(12f);
                    statusLabel.setTypeface(Typeface.DEFAULT_BOLD);
                    statusLabel.setLetterSpacing(0.08f);
                    textCol.addView(statusLabel);

                    liveTextView = new TextView(appCtx);
                    liveTextView.setTextColor(Color.parseColor("#F8FAFC"));
                    liveTextView.setTextSize(21f);
                    liveTextView.setMaxLines(3);
                    liveTextView.setMinWidth(dp(appCtx, 280));
                    liveTextView.setMaxWidth(dp(appCtx, 620));
                    liveTextView.setPadding(0, dp(appCtx, 3), 0, 0);
                    textCol.addView(liveTextView);

                    barRoot.addView(textCol);

                    int overlayType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                            : WindowManager.LayoutParams.TYPE_PHONE;

                    WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                            WindowManager.LayoutParams.WRAP_CONTENT,
                            WindowManager.LayoutParams.WRAP_CONTENT,
                            overlayType,
                            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                    | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                                    | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                            PixelFormat.TRANSLUCENT
                    );
                    lp.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
                    lp.y = dp(appCtx, 40);

                    wm.addView(barRoot, lp);
                }
                applyStateInternal(state, text);
            } catch (Exception ignored) {}
        });
    }

    public static void update(String state, String text) {
        mainHandler.post(() -> {
            cancelPendingHide();
            if (barRoot != null) {
                applyStateInternal(state, text);
            }
        });
    }

    private static void applyStateInternal(String state, String text) {
        if (orbView != null) orbView.setOrbState(state);
        if (liveTextView != null && text != null) liveTextView.setText(text);
        if (statusLabel != null) {
            if ("thinking".equals(state)) {
                statusLabel.setText("JARVIS • PROCESSANDO...");
                statusLabel.setTextColor(Color.parseColor("#38BDF8"));
                if (barBg != null) barBg.setStroke(4, Color.parseColor("#38BDF8"));
            } else if ("speaking".equals(state)) {
                statusLabel.setText("JARVIS");
                statusLabel.setTextColor(Color.parseColor("#FDE047"));
                if (barBg != null) barBg.setStroke(4, Color.parseColor("#FACC15"));
            } else {
                statusLabel.setText("JARVIS • OUVINDO...");
                statusLabel.setTextColor(Color.parseColor("#FACC15"));
                if (barBg != null) barBg.setStroke(4, Color.parseColor("#EAB308"));
            }
        }
    }

    public static void hideDelayed(long delayMs) {
        mainHandler.post(() -> {
            cancelPendingHide();
            pendingHide = JarvisTvOverlayBar::hideNowInternal;
            mainHandler.postDelayed(pendingHide, delayMs);
        });
    }

    public static void hideNow() {
        mainHandler.post(() -> {
            cancelPendingHide();
            hideNowInternal();
        });
    }

    private static void cancelPendingHide() {
        if (pendingHide != null) {
            mainHandler.removeCallbacks(pendingHide);
            pendingHide = null;
        }
    }

    private static void hideNowInternal() {
        try {
            if (wm != null && barRoot != null) {
                wm.removeView(barRoot);
            }
        } catch (Exception ignored) {}
        barRoot = null;
        orbView = null;
        statusLabel = null;
        liveTextView = null;
    }

    // Globo 3D orbital dourado idêntico ao do celular (só anima enquanto visível)
    private static class TvOrb3DView extends View {
        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint dotPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint corePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF oval = new RectF();
        private float angle = 0f;
        private String state = "listening";

        public TvOrb3DView(Context ctx) {
            super(ctx);
            bgPaint.setStyle(Paint.Style.FILL);
            bgPaint.setColor(Color.parseColor("#F20B101C"));
            ringPaint.setStyle(Paint.Style.STROKE);
            dotPaint.setStyle(Paint.Style.FILL);
            corePaint.setStyle(Paint.Style.FILL);
        }

        public void setOrbState(String s) {
            this.state = s != null ? s : "listening";
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float cx = getWidth() / 2f;
            float cy = getHeight() / 2f;
            float r = Math.min(cx, cy) - 4f;
            boolean thinking = "thinking".equals(state);
            boolean speaking = "speaking".equals(state);

            int primaryColor = thinking ? Color.parseColor("#38BDF8") : Color.parseColor("#EAB308");
            int brightColor = thinking ? Color.parseColor("#BAE6FD") : Color.parseColor("#FEF08A");

            // Fundo circular escuro + aro externo
            canvas.drawCircle(cx, cy, r, bgPaint);
            ringPaint.setStrokeWidth(3.2f);
            ringPaint.setColor(primaryColor);
            canvas.drawCircle(cx, cy, r - 1.5f, ringPaint);

            // 3 anéis orbitais 3D inclinados
            float[] tilts = new float[]{28f, -34f, 82f};
            for (int t = 0; t < tilts.length; t++) {
                canvas.save();
                canvas.rotate(tilts[t] + angle * (t == 1 ? -26f : 32f), cx, cy);
                ringPaint.setStrokeWidth(2.0f);
                ringPaint.setColor(primaryColor);
                ringPaint.setAlpha(185);
                float rx = r * (0.84f - t * 0.05f);
                float ry = r * (0.30f + 0.08f * (float) Math.sin(angle * 2f + t));
                oval.set(cx - rx, cy - ry, cx + rx, cy + ry);
                canvas.drawOval(oval, ringPaint);
                canvas.restore();
            }

            // Partículas orbitais com profundidade Z
            float sphereR = r * 0.62f;
            int n = 28;
            double golden = Math.PI * (3.0 - Math.sqrt(5.0));
            for (int i = 0; i < n; i++) {
                double yNorm = 1.0 - (i / (double) (n - 1)) * 2.0;
                double radAtY = Math.sqrt(Math.max(0.0, 1.0 - yNorm * yNorm));
                double theta = golden * i + angle;
                double x3 = Math.cos(theta) * radAtY;
                double z3 = Math.sin(theta) * radAtY;
                float px = cx + (float) (x3 * sphereR);
                float py = cy + (float) (yNorm * sphereR);
                float depth = (float) ((z3 + 1.0) / 2.0);

                dotPaint.setColor(depth > 0.72f ? brightColor : primaryColor);
                dotPaint.setAlpha((int) (80 + depth * 175));
                canvas.drawCircle(px, py, 1.5f + depth * 2.2f, dotPaint);
            }

            // Núcleo solar brilhante pulsando
            float pulse = speaking ? (0.26f + 0.05f * (float) Math.sin(angle * 6f)) : 0.22f;
            corePaint.setColor(primaryColor);
            corePaint.setAlpha(150);
            canvas.drawCircle(cx, cy, r * (pulse + 0.08f), corePaint);
            corePaint.setColor(brightColor);
            corePaint.setAlpha(245);
            canvas.drawCircle(cx, cy, r * pulse, corePaint);

            angle += thinking ? 0.11f : (speaking ? 0.085f : 0.055f);
            if (angle > Math.PI * 200) angle = 0f;
            if (isAttachedToWindow()) {
                postInvalidateDelayed(33L);
            }
        }
    }
}
