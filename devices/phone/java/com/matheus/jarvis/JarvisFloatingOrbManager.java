package com.matheus.jarvis;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Scanner;

public class JarvisFloatingOrbManager {
  private static Context appContext;
  private static WindowManager wm;
  private static Orb3DView orbView;
  private static WindowManager.LayoutParams orbParams;
  private static LinearLayout chatCard;
  private static WindowManager.LayoutParams chatParams;
  private static LinearLayout chatMessagesContainer;
  private static ScrollView chatScroll;
  private static boolean chatOpen = false;
  private static volatile String orbState = "idle"; // idle | active | alert
  private static volatile boolean hasUnreadAlert = false;
  private static volatile int unreadAlertCount = 0;
  private static volatile boolean suspendedForSecurity = false;
  private static final String BASE_URL = "https://163.176.111.18";
  private static final String CHAT_PREFS = "jarvis_orb_chat_cache";
  private static final String CHAT_KEY = "messages_json";

  private static class ChatItem {
    final String role; // user | assistant | alert
    final String title;
    final String text;
    final String time;

    ChatItem(String role, String title, String text, String time) {
      this.role = role;
      this.title = title;
      this.text = text;
      this.time = time;
    }
  }

  private static final List<ChatItem> chatItems = new ArrayList<>();
  private static boolean cacheLoaded = false;

  private static String formatServerTimeLocal(String iso) {
    if (iso == null || iso.trim().isEmpty()) return "";
    String s = iso.trim();
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        return java.time.OffsetDateTime.parse(s)
            .atZoneSameInstant(java.time.ZoneId.systemDefault())
            .format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"));
      }
      if (s.endsWith("Z")) {
        SimpleDateFormat inFmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        inFmt.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
        Date d = inFmt.parse(s.replaceFirst("\\.\\d+", ""));
        if (d != null) return new SimpleDateFormat("HH:mm", Locale.getDefault()).format(d);
      }
    } catch (Exception ignored) {}
    int tPos = s.indexOf('T');
    return (tPos > 0 && s.length() >= tPos + 6) ? s.substring(tPos + 1, tPos + 6) : "";
  }

  private static String nowHHmm() {
    return new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date());
  }

  private static int dp(Context ctx, int v) {
    return Math.round(TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP, v, ctx.getResources().getDisplayMetrics()));
  }

  public static boolean hasPendingAlert() {
    return hasUnreadAlert;
  }

  public static void setOrbState(String state) {
    String next = state != null ? state : "idle";
    if ("idle".equals(next) && hasUnreadAlert) {
      orbState = "alert";
    } else {
      orbState = next;
    }
    new Handler(Looper.getMainLooper()).post(() -> {
      if (orbView != null) orbView.invalidate();
            if ("idle".equals(orbState)) JarvisLockWakeActivity.dismissIfOpen();
    });
  }

  private static synchronized void ensureCacheLoaded(Context ctx) {
    if (cacheLoaded || ctx == null) return;
    cacheLoaded = true;
    try {
      SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(CHAT_PREFS, Context.MODE_PRIVATE);
      String raw = sp.getString(CHAT_KEY, "[]");
      JSONArray arr = new JSONArray(raw);
      chatItems.clear();
      for (int i = 0; i < arr.length(); i++) {
        JSONObject o = arr.optJSONObject(i);
        if (o == null) continue;
        String txt = o.optString("text", "").trim();
        if (txt.isEmpty()) continue;
        chatItems.add(new ChatItem(
          o.optString("role", "assistant"),
          o.optString("title", ""),
          txt,
          o.optString("time", "")
        ));
      }
    } catch (Exception ignored) {}
  }

  private static synchronized void persistCache(Context ctx) {
    if (ctx == null) return;
    try {
      int start = Math.max(0, chatItems.size() - 50);
      JSONArray arr = new JSONArray();
      for (int i = start; i < chatItems.size(); i++) {
        ChatItem it = chatItems.get(i);
        JSONObject o = new JSONObject();
        o.put("role", it.role);
        o.put("title", it.title);
        o.put("text", it.text);
        o.put("time", it.time);
        arr.put(o);
      }
      SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(CHAT_PREFS, Context.MODE_PRIVATE);
      sp.edit().putString(CHAT_KEY, arr.toString()).apply();
    } catch (Exception ignored) {}
  }

  private static synchronized void pushLocalItem(Context ctx, String role, String title, String text) {
    if (ctx != null) appContext = ctx.getApplicationContext();
    ensureCacheLoaded(appContext);
    String clean = text != null ? text.trim() : "";
    if (clean.isEmpty()) return;
    chatItems.add(new ChatItem(role, title != null ? title : "", clean, nowHHmm()));
    while (chatItems.size() > 60) chatItems.remove(0);
    persistCache(appContext);
  }

  public static void appendExternalTurn(Context ctx, String userTranscript, String jarvisReply) {
    if (ctx != null) appContext = ctx.getApplicationContext();
    if (userTranscript != null && !userTranscript.trim().isEmpty()) {
      pushLocalItem(appContext, "user", "Você", userTranscript.trim());
    }
    if (jarvisReply != null && !jarvisReply.trim().isEmpty()) {
      pushLocalItem(appContext, "assistant", "JARVIS", jarvisReply.trim());
    }
    refreshChatUi();
  }

  public static void notifyGoldenAlert(Context ctx, String title, String message) {
    if (ctx != null) appContext = ctx.getApplicationContext();
    String clean = message != null ? message.trim() : "";
    if (clean.isEmpty()) return;
    String lbl = (title != null && !title.trim().isEmpty()) ? title.trim() : "JARVIS";
    pushLocalItem(appContext, "alert", lbl, clean);

    if (!chatOpen) {
      hasUnreadAlert = true;
      unreadAlertCount++;
      orbState = "alert";
      if (!SensitiveAppGuard.isProtectedNow()) {
        try { JarvisVoiceService.playAlertChime(); } catch (Exception ignored) {}
      }
      new Handler(Looper.getMainLooper()).post(() -> {
        if (orbView != null) orbView.invalidate();
      });
    } else {
      refreshChatUi();
    }
  }

  public static void attach(Context ctx) {
    if (ctx != null) {
      appContext = ctx.getApplicationContext();
      ensureCacheLoaded(appContext);
    }
    new Handler(Looper.getMainLooper()).post(() -> {
      try {
        Context aCtx = ctx.getApplicationContext();
        if (suspendedForSecurity || SensitiveAppGuard.isProtectedNow()) return;
        if (!Settings.canDrawOverlays(aCtx)) return;
        if (orbView != null) return;

        wm = (WindowManager) aCtx.getSystemService(Context.WINDOW_SERVICE);
        int sizePx = dp(aCtx, 62);

        orbView = new Orb3DView(aCtx);
        int overlayType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
          ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
          : WindowManager.LayoutParams.TYPE_PHONE;

        orbParams = new WindowManager.LayoutParams(
          sizePx,
          sizePx,
          overlayType,
          WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
          PixelFormat.TRANSLUCENT
        );
        orbParams.gravity = Gravity.TOP | Gravity.START;
        orbParams.x = dp(aCtx, 18);
        orbParams.y = dp(aCtx, 180);

        final int touchSlop = ViewConfiguration.get(aCtx).getScaledTouchSlop();
        orbView.setOnTouchListener(new View.OnTouchListener() {
          private int initX, initY;
          private float touchX, touchY;
          private boolean moved;

          @Override
          public boolean onTouch(View v, MotionEvent e) {
            switch (e.getActionMasked()) {
              case MotionEvent.ACTION_DOWN:
                initX = orbParams.x;
                initY = orbParams.y;
                touchX = e.getRawX();
                touchY = e.getRawY();
                moved = false;
                return true;
              case MotionEvent.ACTION_MOVE:
                int dx = Math.round(e.getRawX() - touchX);
                int dy = Math.round(e.getRawY() - touchY);
                if (Math.abs(dx) > touchSlop || Math.abs(dy) > touchSlop) {
                  moved = true;
                }
                if (moved && wm != null && orbView != null) {
                  orbParams.x = initX + dx;
                  orbParams.y = initY + dy;
                  wm.updateViewLayout(orbView, orbParams);
                  if (chatOpen && chatCard != null && chatParams != null) {
                    chatParams.y = Math.max(dp(aCtx, 40), orbParams.y + sizePx + dp(aCtx, 8));
                    wm.updateViewLayout(chatCard, chatParams);
                  }
                }
                return true;
              case MotionEvent.ACTION_UP:
                if (!moved) {
                  toggleMiniChat(aCtx);
                }
                return true;
            }
            return false;
          }
        });

        wm.addView(orbView, orbParams);
      } catch (Exception ignored) {}
    });
  }

  public static void setSuspendedForSecurity(Context ctx, boolean suspended) {
    suspendedForSecurity = suspended;
    if (suspended) {
      detach();
    } else if (ctx != null) {
      attach(ctx.getApplicationContext());
    }
  }

  public static void detach() {
    new Handler(Looper.getMainLooper()).post(() -> {
      try {
        if (wm != null && chatCard != null) wm.removeView(chatCard);
      } catch (Exception ignored) {}
      try {
        if (wm != null && orbView != null) wm.removeView(orbView);
      } catch (Exception ignored) {}
      chatCard = null;
      chatMessagesContainer = null;
      chatScroll = null;
      orbView = null;
      chatOpen = false;
    });
  }

  public static void openPairingCard(Context ctx) {
    if (ctx != null) appContext = ctx.getApplicationContext();
    new Handler(Looper.getMainLooper()).post(() -> {
      try {
        if (chatOpen && chatCard != null) return;
        if (wm == null) wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);

        chatCard = new LinearLayout(ctx);
        chatCard.setOrientation(LinearLayout.VERTICAL);
        chatCard.setPadding(dp(ctx, 14), dp(ctx, 12), dp(ctx, 14), dp(ctx, 12));

        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#F5080F1E"));
        cardBg.setCornerRadius(dp(ctx, 18));
        cardBg.setStroke(dp(ctx, 1), Color.parseColor("#F59E0B"));
        chatCard.setBackground(cardBg);

        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        TextView title = new TextView(ctx);
        title.setText("🔐 Vincular Dispositivo");
        title.setTextColor(Color.parseColor("#FBBF24"));
        title.setTextSize(13.5f);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        TextView btnClose = new TextView(ctx);
        btnClose.setText("✕");
        btnClose.setTextColor(Color.parseColor("#94A3B8"));
        btnClose.setTextSize(15f);
        btnClose.setPadding(dp(ctx, 8), 0, dp(ctx, 4), 0);
        btnClose.setOnClickListener(v -> closeMiniChat());
        header.addView(title);
        header.addView(btnClose);
        chatCard.addView(header);

        TextView desc = new TextView(ctx);
        String curDev = JarvisDeviceIdentity.isPaired(ctx) ? ("Ligado: " + JarvisDeviceIdentity.getCustomName(ctx) + "\n") : "";
        desc.setText(curDev + "Introduza o Código de Acesso (JRV-...) gerado na aba Dispositivos:");
        desc.setTextColor(Color.parseColor("#CBD5E1"));
        desc.setTextSize(11.5f);
        desc.setPadding(0, dp(ctx, 6), 0, dp(ctx, 8));
        chatCard.addView(desc);

        EditText codeInput = new EditText(ctx);
        codeInput.setHint("Ex: JRV-4829-K7P2");
        codeInput.setHintTextColor(Color.parseColor("#64748B"));
        codeInput.setTextColor(Color.parseColor("#22D3EE"));
        codeInput.setTextSize(14f);
        codeInput.setSingleLine(true);
        codeInput.setPadding(dp(ctx, 10), dp(ctx, 8), dp(ctx, 10), dp(ctx, 8));
        GradientDrawable inBg = new GradientDrawable();
        inBg.setColor(Color.parseColor("#0F172A"));
        inBg.setCornerRadius(dp(ctx, 10));
        inBg.setStroke(1, Color.parseColor("#38BDF8"));
        codeInput.setBackground(inBg);
        chatCard.addView(codeInput);

        TextView statusTxt = new TextView(ctx);
        statusTxt.setTextColor(Color.parseColor("#F87171"));
        statusTxt.setTextSize(11f);
        statusTxt.setPadding(0, dp(ctx, 4), 0, dp(ctx, 6));
        chatCard.addView(statusTxt);

        TextView btnPair = new TextView(ctx);
        btnPair.setText("✅ Ativar Dispositivo");
        btnPair.setTextColor(Color.parseColor("#020617"));
        btnPair.setTextSize(13f);
        btnPair.setGravity(Gravity.CENTER);
        btnPair.setPadding(dp(ctx, 12), dp(ctx, 9), dp(ctx, 12), dp(ctx, 9));
        GradientDrawable btnBg = new GradientDrawable();
        btnBg.setColor(Color.parseColor("#22D3EE"));
        btnBg.setCornerRadius(dp(ctx, 12));
        btnPair.setBackground(btnBg);
        btnPair.setOnClickListener(v -> {
          String code = codeInput.getText().toString().trim();
          statusTxt.setTextColor(Color.parseColor("#38BDF8"));
          statusTxt.setText("A validar código...");
          new Thread(() -> {
            String res = JarvisDeviceIdentity.pairWithCode(ctx, code);
            new Handler(Looper.getMainLooper()).post(() -> {
              if (res.startsWith("OK:")) {
                closeMiniChat();
                pushLocalItem(ctx, "assistant", "JARVIS", "✅ Ligado como: " + res.substring(3));
                openMiniChat(ctx);
              } else {
                statusTxt.setTextColor(Color.parseColor("#F87171"));
                statusTxt.setText("❌ " + res);
              }
            });
          }).start();
        });
        chatCard.addView(btnPair);

        int overlayType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
          ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
          : WindowManager.LayoutParams.TYPE_PHONE;
        chatParams = new WindowManager.LayoutParams(
          dp(ctx, 300),
          WindowManager.LayoutParams.WRAP_CONTENT,
          overlayType,
          WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
          PixelFormat.TRANSLUCENT
        );
        chatParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        chatParams.y = Math.max(dp(ctx, 60), (orbParams != null ? orbParams.y + dp(ctx, 66) : dp(ctx, 240)));
        wm.addView(chatCard, chatParams);
        chatOpen = true;
      } catch (Exception ignored) {}
    });
  }

  public static void toggleMiniChat(Context ctx) {
    if (chatOpen) {
      closeMiniChat();
    } else if (!JarvisDeviceIdentity.isPaired(ctx)) {
      openPairingCard(ctx);
    } else {
      openMiniChat(ctx);
    }
  }

  public static void closeMiniChat() {
    new Handler(Looper.getMainLooper()).post(() -> {
      try {
        if (wm != null && chatCard != null) {
          wm.removeView(chatCard);
        }
      } catch (Exception ignored) {}
      chatCard = null;
      chatMessagesContainer = null;
      chatScroll = null;
      chatOpen = false;
    });
  }

  public static void openMiniChat(Context ctx) {
    if (ctx != null) {
      appContext = ctx.getApplicationContext();
      ensureCacheLoaded(appContext);
    }
    // Ao abrir o balão, marca o alerta dourado como visto
    hasUnreadAlert = false;
    unreadAlertCount = 0;
    if ("alert".equals(orbState)) orbState = "idle";

    new Handler(Looper.getMainLooper()).post(() -> {
      try {
        if (orbView != null) orbView.invalidate();
        if (chatOpen && chatCard != null) return;
        if (wm == null) wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);

        chatCard = new LinearLayout(ctx);
        chatCard.setOrientation(LinearLayout.VERTICAL);
        chatCard.setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 12), dp(ctx, 10));

        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#F2070E1C"));
        cardBg.setCornerRadius(dp(ctx, 18));
        cardBg.setStroke(dp(ctx, 1), Color.parseColor("#38BDF8"));
        chatCard.setBackground(cardBg);

        // Cabeçalho compacto em 1 única linha
        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        TextView title = new TextView(ctx);
        title.setText("🌐 " + JarvisDeviceIdentity.getCustomName(ctx));
        title.setTextColor(Color.parseColor("#38BDF8"));
        title.setTextSize(12.5f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        TextView btnRefresh = makeHeaderPill(ctx, "🔄", "#93C5FD");
        btnRefresh.setOnClickListener(v -> syncHistoryFromServer(ctx));

        TextView btnToken = makeHeaderPill(ctx, "🔑", "#FDE68A");
        btnToken.setOnClickListener(v -> {
          closeMiniChat();
          openPairingCard(ctx);
        });

        TextView btnChrome = makeHeaderPill(ctx, "⚙️", "#E0F2FE");
        btnChrome.setOnClickListener(v -> {
          closeMiniChat();
          Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(BASE_URL + "/settings.html"));
          i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
          ctx.startActivity(i);
        });

        TextView btnClose = new TextView(ctx);
        btnClose.setText("✕");
        btnClose.setTextColor(Color.parseColor("#94A3B8"));
        btnClose.setTextSize(15f);
        btnClose.setPadding(dp(ctx, 8), dp(ctx, 2), dp(ctx, 2), dp(ctx, 2));
        btnClose.setOnClickListener(v -> closeMiniChat());

        header.addView(title);
        header.addView(btnRefresh);
        header.addView(btnToken);
        header.addView(btnChrome);
        header.addView(btnClose);
        chatCard.addView(header);

        // Área de histórico completo com rolagem
        chatScroll = new ScrollView(ctx);
        LinearLayout.LayoutParams scrollLp = new LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT, dp(ctx, 260));
        scrollLp.topMargin = dp(ctx, 8);
        scrollLp.bottomMargin = dp(ctx, 8);
        chatScroll.setLayoutParams(scrollLp);

        chatMessagesContainer = new LinearLayout(ctx);
        chatMessagesContainer.setOrientation(LinearLayout.VERTICAL);
        chatMessagesContainer.setLayoutParams(new LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        chatScroll.addView(chatMessagesContainer);
        chatCard.addView(chatScroll);

        // Linha de entrada
        LinearLayout inputRow = new LinearLayout(ctx);
        inputRow.setOrientation(LinearLayout.HORIZONTAL);
        inputRow.setGravity(Gravity.CENTER_VERTICAL);

        EditText input = new EditText(ctx);
        input.setHint("Falar ou digitar...");
        input.setHintTextColor(Color.parseColor("#64748B"));
        input.setTextColor(Color.WHITE);
        input.setTextSize(13f);
        input.setMaxLines(3);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        input.setImeOptions(EditorInfo.IME_ACTION_SEND);
        input.setPadding(dp(ctx, 10), dp(ctx, 7), dp(ctx, 10), dp(ctx, 7));
        GradientDrawable inBg = new GradientDrawable();
        inBg.setColor(Color.parseColor("#0F172A"));
        inBg.setCornerRadius(dp(ctx, 12));
        inBg.setStroke(1, Color.parseColor("#334155"));
        input.setBackground(inBg);
        input.setLayoutParams(new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        TextView btnSend = new TextView(ctx);
        btnSend.setText("➤");
        btnSend.setTextColor(Color.parseColor("#020617"));
        btnSend.setTextSize(14f);
        btnSend.setGravity(Gravity.CENTER);
        btnSend.setPadding(dp(ctx, 12), dp(ctx, 8), dp(ctx, 12), dp(ctx, 8));
        GradientDrawable sendBg = new GradientDrawable();
        sendBg.setColor(Color.parseColor("#22D3EE"));
        sendBg.setCornerRadius(dp(ctx, 12));
        btnSend.setBackground(sendBg);
        LinearLayout.LayoutParams sendLp = new LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        sendLp.leftMargin = dp(ctx, 6);
        btnSend.setLayoutParams(sendLp);

        btnSend.setOnClickListener(v -> {
          String msg = input.getText().toString().trim();
          if (msg.isEmpty()) return;
          input.setText("");
          pushLocalItem(ctx, "user", "Você", msg);
          refreshChatUi();
          sendToJarvis(ctx, msg);
        });

        inputRow.addView(input);
        inputRow.addView(btnSend);
        chatCard.addView(inputRow);

        int overlayType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
          ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
          : WindowManager.LayoutParams.TYPE_PHONE;

        chatParams = new WindowManager.LayoutParams(
          dp(ctx, 315),
          WindowManager.LayoutParams.WRAP_CONTENT,
          overlayType,
          WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
          PixelFormat.TRANSLUCENT
        );
        chatParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        chatParams.y = Math.max(dp(ctx, 50), (orbParams != null ? orbParams.y + dp(ctx, 68) : dp(ctx, 210)));

        wm.addView(chatCard, chatParams);
        chatOpen = true;
        refreshChatUi();
        syncHistoryFromServer(ctx);
      } catch (Exception ignored) {}
    });
  }

  private static TextView makeHeaderPill(Context ctx, String label, String colorHex) {
    TextView tv = new TextView(ctx);
    tv.setText(label);
    tv.setTextColor(Color.parseColor(colorHex));
    tv.setTextSize(11.5f);
    tv.setPadding(dp(ctx, 7), dp(ctx, 4), dp(ctx, 7), dp(ctx, 4));
    GradientDrawable bg = new GradientDrawable();
    bg.setColor(Color.parseColor("#1E293B"));
    bg.setCornerRadius(dp(ctx, 10));
    tv.setBackground(bg);
    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    lp.rightMargin = dp(ctx, 5);
    tv.setLayoutParams(lp);
    return tv;
  }

  private static void refreshChatUi() {
    new Handler(Looper.getMainLooper()).post(() -> {
      if (!chatOpen || chatMessagesContainer == null || appContext == null) return;
      Context ctx = appContext;
      chatMessagesContainer.removeAllViews();

      List<ChatItem> snapshot;
      synchronized (JarvisFloatingOrbManager.class) {
        snapshot = new ArrayList<>(chatItems);
      }

      if (snapshot.isEmpty()) {
        TextView empty = new TextView(ctx);
        empty.setText("Pronto. Diga 'Jarvis' ou digite abaixo para iniciar o histórico:");
        empty.setTextColor(Color.parseColor("#94A3B8"));
        empty.setTextSize(12f);
        empty.setPadding(dp(ctx, 4), dp(ctx, 8), dp(ctx, 4), dp(ctx, 8));
        chatMessagesContainer.addView(empty);
        return;
      }

      for (ChatItem item : snapshot) {
        boolean isUser = "user".equals(item.role);
        boolean isAlert = "alert".equals(item.role);

        LinearLayout wrapper = new LinearLayout(ctx);
        wrapper.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams wLp = new LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        wLp.bottomMargin = dp(ctx, 7);
        wrapper.setLayoutParams(wLp);
        wrapper.setGravity(isUser ? Gravity.END : Gravity.START);

        LinearLayout bubble = new LinearLayout(ctx);
        bubble.setOrientation(LinearLayout.VERTICAL);
        bubble.setPadding(dp(ctx, 10), dp(ctx, 7), dp(ctx, 10), dp(ctx, 7));

        GradientDrawable bBg = new GradientDrawable();
        bBg.setCornerRadius(dp(ctx, 12));
        if (isUser) {
          bBg.setColor(Color.parseColor("#173452"));
          bBg.setStroke(1, Color.parseColor("#38BDF8"));
        } else if (isAlert) {
          bBg.setColor(Color.parseColor("#2A1D06"));
          bBg.setStroke(dp(ctx, 1), Color.parseColor("#F59E0B"));
        } else {
          bBg.setColor(Color.parseColor("#0F172A"));
          bBg.setStroke(1, Color.parseColor("#334155"));
        }
        bubble.setBackground(bBg);

        LinearLayout.LayoutParams bLp = new LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        if (isUser) bLp.leftMargin = dp(ctx, 32);
        else bLp.rightMargin = dp(ctx, 16);
        bubble.setLayoutParams(bLp);

        TextView head = new TextView(ctx);
        String who = isUser ? "Você" : (isAlert ? ("✨ " + (item.title.isEmpty() ? "ALERTA JARVIS" : item.title)) : "JARVIS");
        head.setText(item.time.isEmpty() ? who : (who + " • " + item.time));
        head.setTextSize(10f);
        head.setTypeface(Typeface.DEFAULT_BOLD);
        head.setTextColor(Color.parseColor(isUser ? "#7DD3FC" : (isAlert ? "#FBBF24" : "#38BDF8")));
        bubble.addView(head);

        TextView body = new TextView(ctx);
        body.setText(item.text);
        body.setTextSize(12.2f);
        body.setLineSpacing(3f, 1.08f);
        body.setTextColor(Color.parseColor(isAlert ? "#FEF3C7" : "#E2E8F0"));
        body.setPadding(0, dp(ctx, 2), 0, 0);
        bubble.addView(body);

        wrapper.addView(bubble);
        chatMessagesContainer.addView(wrapper);
      }

      if (chatScroll != null) {
        chatScroll.post(() -> chatScroll.fullScroll(View.FOCUS_DOWN));
      }
    });
  }

  private static void syncHistoryFromServer(Context ctx) {
    if (ctx == null) return;
    final Context aCtx = ctx.getApplicationContext();
    new Thread(() -> {
      try {
        String devId = JarvisDeviceIdentity.getDeviceId(aCtx);
        String devTok = JarvisDeviceIdentity.getDeviceToken(aCtx);
        if (devId.isEmpty() || devTok.isEmpty()) return;

        HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/device/chat-history?sessionId=sess_main_admin&limit=45").openConnection();
        c.setRequestMethod("GET");
        c.setRequestProperty("x-device-id", devId);
        c.setRequestProperty("x-device-token", devTok);
        c.setConnectTimeout(4500);
        c.setReadTimeout(7000);

        if (c.getResponseCode() != 200) {
          c.disconnect();
          return;
        }
        Scanner sc = new Scanner(c.getInputStream(), "UTF-8").useDelimiter("\\A");
        JSONObject res = new JSONObject(sc.hasNext() ? sc.next() : "{}");
        c.disconnect();

        JSONArray rows = res.optJSONArray("data");
        if (rows == null || rows.length() == 0) return;

        List<ChatItem> fetched = new ArrayList<>();
        for (int i = 0; i < rows.length(); i++) {
          JSONObject r = rows.optJSONObject(i);
          if (r == null) continue;
          String roleRaw = r.optString("role", "assistant");
          String content = r.optString("content", "").trim();
          if (content.isEmpty()) continue;
          String role = "user".equals(roleRaw) ? "user" : "assistant";
          String title = "user".equals(role) ? "Você" : "JARVIS";
          if (content.startsWith("[ALERTA")) {
            role = "alert";
            int endIdx = content.indexOf(']');
            if (endIdx > 0) {
              String hdr = content.substring(1, endIdx).replace("ALERTA |", "").replace("ALERTA", "").trim();
              if (!hdr.isEmpty()) title = hdr;
              content = content.substring(endIdx + 1).trim();
            }
          }
          String createdAt = r.optString("created_at", "");
          String hhmm = formatServerTimeLocal(createdAt);
          fetched.add(new ChatItem(role, title, content, hhmm));
        }

        if (!fetched.isEmpty()) {
          synchronized (JarvisFloatingOrbManager.class) {
            chatItems.clear();
            chatItems.addAll(fetched);
          }
          persistCache(aCtx);
          refreshChatUi();
        }
      } catch (Exception ignored) {}
    }).start();
  }

  private static void sendToJarvis(Context ctx, String text) {
    final Context aCtx = ctx != null ? ctx.getApplicationContext() : appContext;
    setOrbState("active");
    new Thread(() -> {
      try {
        String devId = JarvisDeviceIdentity.getDeviceId(aCtx);
        String devTok = JarvisDeviceIdentity.getDeviceToken(aCtx);

        HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/v1/webhook/ingress").openConnection();
        c.setRequestMethod("POST");
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("x-device-id", devId);
        c.setRequestProperty("x-device-token", devTok);
        c.setConnectTimeout(6000);
        c.setReadTimeout(55000);
        c.setDoOutput(true);

        JSONObject body = new JSONObject();
        body.put("prompt", text);
        body.put("textPrompt", text);
        body.put("identityToken", "Matheus-Admin");
        body.put("sessionId", "sess_main_admin");
        body.put("deviceId", devId);
        body.put("modelInfo", JarvisDeviceIdentity.getModelInfo());
        body.put("deviceToken", devTok);

        try (OutputStream os = c.getOutputStream()) {
          os.write(body.toString().getBytes(StandardCharsets.UTF_8));
        }

        Scanner sc = new Scanner(c.getInputStream(), "UTF-8").useDelimiter("\\A");
        JSONObject res = new JSONObject(sc.hasNext() ? sc.next() : "{}");
        JSONObject data = res.optJSONObject("data");
        String reply = data != null ? data.optString("response", res.optString("response", "Pronto.")) : res.optString("response", "Pronto.");
        c.disconnect();

        if (!chatOpen) {
          notifyGoldenAlert(aCtx, "Resposta JARVIS", reply);
        } else {
          pushLocalItem(aCtx, "assistant", "JARVIS", reply);
          refreshChatUi();
        }
      } catch (Exception e) {
        pushLocalItem(aCtx, "assistant", "JARVIS", "Falha de conexão (" + e.getMessage() + ")");
        refreshChatUi();
      } finally {
        setOrbState("idle");
      }
    }).start();
  }

  // View customizada que desenha o Globo 3D Geodésico girando + Alerta Dourado Pulsante
  private static class Orb3DView extends View {
    private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint haloPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint dotPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint corePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF oval = new RectF();
    private float angle = 0f;

    public Orb3DView(Context ctx) {
      super(ctx);
      bgPaint.setStyle(Paint.Style.FILL);
      bgPaint.setColor(Color.parseColor("#E6060D1A"));
      ringPaint.setStyle(Paint.Style.STROKE);
      haloPaint.setStyle(Paint.Style.STROKE);
      dotPaint.setStyle(Paint.Style.FILL);
      corePaint.setStyle(Paint.Style.FILL);
    }

    @Override
    protected void onDraw(Canvas canvas) {
      super.onDraw(canvas);
      float w = getWidth();
      float h = getHeight();
      float cx = w / 2f;
      float cy = h / 2f;
      float r = Math.min(cx, cy) - 5f;
      boolean isUnpaired = !JarvisDeviceIdentity.isPaired(getContext());
      boolean isActive = "active".equals(orbState);
      boolean isAlert = !isActive && ("alert".equals(orbState) || hasUnreadAlert);

      // Halo pulsante dourado externo quando JARVIS chama atenção
      if (isAlert) {
        float pulse = 0.5f + 0.5f * (float) Math.sin(angle * 3.2f);
        haloPaint.setColor(Color.parseColor("#F59E0B"));
        haloPaint.setStrokeWidth(3.5f + pulse * 3.0f);
        haloPaint.setAlpha((int) (70 + pulse * 165));
        canvas.drawCircle(cx, cy, r + 1.5f, haloPaint);
      }

      // Fundo circular escuro
      bgPaint.setColor(Color.parseColor(isAlert ? "#EB161004" : "#E6060D1A"));
      canvas.drawCircle(cx, cy, r, bgPaint);

      ringPaint.setStrokeWidth((isActive || isAlert) ? 3.2f : 2.0f);
      ringPaint.setColor(
        isUnpaired ? Color.parseColor("#F59E0B")
        : isAlert ? Color.parseColor("#FBBF24")
        : isActive ? Color.parseColor("#00FFFF")
        : Color.parseColor("#38BDF8")
      );
      canvas.drawCircle(cx, cy, r - 1f, ringPaint);

      // Anéis giroscópicos 3D inclinados
      canvas.save();
      canvas.rotate(angle * (isAlert ? 48f : 35f), cx, cy);
      ringPaint.setStrokeWidth(isAlert ? 2.0f : 1.5f);
      ringPaint.setColor(Color.parseColor(isAlert ? "#CCFDE047" : "#8022D3EE"));
      float rx = r * 0.82f;
      float ry = r * (0.28f + 0.14f * (float) Math.sin(angle * 2f));
      oval.set(cx - rx, cy - ry, cx + rx, cy + ry);
      canvas.drawOval(oval, ringPaint);
      canvas.restore();

      canvas.save();
      canvas.rotate(-angle * (isAlert ? 36f : 25f) + 60f, cx, cy);
      ringPaint.setColor(Color.parseColor(isAlert ? "#B3F59E0B" : "#8022D3EE"));
      oval.set(cx - rx * 0.78f, cy - ry * 0.9f, cx + rx * 0.78f, cy + ry * 0.9f);
      canvas.drawOval(oval, ringPaint);
      canvas.restore();

      // Esfera Fibonacci 3D girando (42 pontos com profundidade Z)
      float sphereR = r * 0.56f;
      int n = 42;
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

        dotPaint.setColor(
          isAlert ? Color.parseColor("#FDE047")
          : isActive ? Color.parseColor("#67E8F9")
          : Color.parseColor("#38BDF8")
        );
        dotPaint.setAlpha((int) (65 + depth * 190));
        canvas.drawCircle(px, py, 1.4f + depth * (isAlert ? 2.2f : 1.9f), dotPaint);
      }

      // Núcleo central energético (pulsa em dourado no alerta)
      float coreScale = isAlert
        ? (0.20f + 0.06f * (float) Math.sin(angle * 3.5f))
        : (isActive ? 0.22f : 0.15f);
      corePaint.setColor(
        isAlert ? Color.parseColor("#FEF08A")
        : isActive ? Color.parseColor("#A5F3FC")
        : Color.parseColor("#22D3EE")
      );
      corePaint.setAlpha((isActive || isAlert) ? 235 : 140);
      canvas.drawCircle(cx, cy, r * coreScale, corePaint);

      // Ponto indicador dourado no topo direito quando há mensagem não lida
      if (isAlert) {
        float bx = cx + r * 0.66f;
        float by = cy - r * 0.66f;
        corePaint.setColor(Color.parseColor("#F59E0B"));
        corePaint.setAlpha(255);
        canvas.drawCircle(bx, by, 7.5f, corePaint);
        corePaint.setColor(Color.parseColor("#FEF9C3"));
        canvas.drawCircle(bx, by, 3.5f, corePaint);
      }

      angle += (isActive || isAlert) ? 0.09f : 0.045f;
      if (angle > Math.PI * 200) angle = 0f;
      postInvalidateDelayed(33L);
    }
  }
}
