package com.matheus.jarvis;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;
import android.provider.AlarmClock;
import android.webkit.MimeTypeMap;
import androidx.core.content.FileProvider;
import org.json.JSONObject;
import java.io.File;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class JarvisUiController {
    private static Context appCtx;
    private static volatile boolean torchState = false;
    private static String norm(String s) {
        if (s == null) return "";
        return Normalizer.normalize(s.toLowerCase(Locale.ROOT), Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
                .trim();
    }

    public static void execute(Context ctx, JSONObject obj) {
        if (ctx != null) appCtx = ctx.getApplicationContext();
        String reqId = obj.optString("requestId", "");
        String action = obj.optString("action", "");
        JarvisAccessibilityService acc = JarvisAccessibilityService.instance;

        if (SensitiveAppGuard.isProtectedNow()) {
      postAck(ctx, reqId, "ERR:Ação bloqueada por segurança enquanto aplicativo bancário ou campo de senha estiver ativo.");
      return;
    }
    if ("set_alarm".equals(action)) {
      try {
        int hour = obj.optInt("hour", 7);
        int minute = obj.optInt("minute", 0);
        String label = obj.optString("label", "JARVIS");
        Intent ai = new Intent(AlarmClock.ACTION_SET_ALARM)
          .putExtra(AlarmClock.EXTRA_HOUR, hour)
          .putExtra(AlarmClock.EXTRA_MINUTES, minute)
          .putExtra(AlarmClock.EXTRA_MESSAGE, label)
          .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (acc != null) acc.startActivity(ai); else ctx.startActivity(ai);
        postAck(ctx, reqId, String.format(Locale.ROOT, "ACK:Despertador definido para %02d:%02d (%s).", hour, minute, label));
      } catch (Exception e) {
        postAck(ctx, reqId, "ERR:Falha ao criar despertador: " + e.getMessage());
      }
      return;
    }
    if ("set_timer".equals(action)) {
      try {
        int secs = Math.max(1, obj.optInt("seconds", 60));
        String label = obj.optString("label", "JARVIS");
        Intent ti = new Intent(AlarmClock.ACTION_SET_TIMER)
          .putExtra(AlarmClock.EXTRA_LENGTH, secs)
          .putExtra(AlarmClock.EXTRA_MESSAGE, label)
          .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (acc != null) acc.startActivity(ti); else ctx.startActivity(ti);
        postAck(ctx, reqId, "ACK:Timer iniciado para " + secs + " segundos.");
      } catch (Exception e) {
        postAck(ctx, reqId, "ERR:Falha ao iniciar timer: " + e.getMessage());
      }
      return;
    }
    if ("open_whatsapp_chat".equals(action)) {
      try {
        String phone = obj.optString("phone", "").replaceAll("\\D", "");
        String contact = obj.optString("contact", phone);
        if (phone.length() < 10) {
          postAck(ctx, reqId, "ERR:Número de telefone insuficiente para abrir conversa direta.");
          return;
        }
        String msgTxt = obj.optString("text", "").trim();
                String waUrl = "https://api.whatsapp.com/send?phone=" + phone + (msgTxt.isEmpty() ? "" : "&text=" + Uri.encode(msgTxt));
                Intent wi = new Intent(Intent.ACTION_VIEW, Uri.parse(waUrl));
        wi.setPackage("com.whatsapp");
        wi.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
          if (acc != null) acc.startActivity(wi); else ctx.startActivity(wi);
        } catch (Exception noMainWa) {
          wi.setPackage(null);
          if (acc != null) acc.startActivity(wi); else ctx.startActivity(wi);
        }
        postAck(ctx, reqId, "ACK:Conversa com " + contact + " aberta no WhatsApp.");
      } catch (Exception e) {
        postAck(ctx, reqId, "ERR:Falha ao abrir conversa no WhatsApp: " + e.getMessage());
      }
      return;
    }
    if ("organize_folder".equals(action)) {
      String folder = obj.optString("path", "Download").trim();
      if (folder.equalsIgnoreCase("downloads")) folder = "Download";
      else if (folder.equalsIgnoreCase("documents") || folder.equalsIgnoreCase("documentos")) folder = "Documents";
      File dir = new File(Environment.getExternalStorageDirectory(), folder);
      if (!dir.exists() || !dir.isDirectory()) {
        postAck(ctx, reqId, "ERR:Pasta não encontrada no aparelho: " + folder);
        return;
      }
      int moved = 0;
      File[] files = dir.listFiles();
      if (files != null) {
        for (File f : files) {
          if (!f.isFile()) continue;
          String low = f.getName().toLowerCase(Locale.ROOT);
          String cat = null;
          if (low.endsWith(".pdf") || low.endsWith(".doc") || low.endsWith(".docx") || low.endsWith(".txt") || low.endsWith(".xlsx") || low.endsWith(".csv")) cat = "Documentos";
          else if (low.endsWith(".jpg") || low.endsWith(".jpeg") || low.endsWith(".png") || low.endsWith(".webp")) cat = "Imagens";
          else if (low.endsWith(".mp4") || low.endsWith(".mkv") || low.endsWith(".mov")) cat = "Videos";
          else if (low.endsWith(".mp3") || low.endsWith(".wav") || low.endsWith(".m4a")) cat = "Audios";
          else if (low.endsWith(".apk") || low.endsWith(".zip") || low.endsWith(".rar")) cat = "Instaladores";
          if (cat != null) {
            File destDir = new File(dir, cat);
            if (!destDir.exists()) destDir.mkdirs();
            if (f.renameTo(new File(destDir, f.getName()))) moved++;
          }
        }
      }
      postAck(ctx, reqId, "ACK:Organizados " + moved + " arquivos na pasta " + folder + ".");
      return;
    }
    if ("search_files".equals(action)) {
            String q = obj.optString("query", "").trim();
            postAck(ctx, reqId, "ACK:" + searchLocalFiles(q));
            return;
        }
        if ("open_file".equals(action)) {
            String path = obj.optString("path", "").trim();
            postAck(ctx, reqId, "ACK:" + openLocalFile(ctx, path));
            return;
        }
        if ("open_and_read".equals(action)) {
            String app = obj.optString("app", "").trim();
            boolean opened = (acc != null && acc.launchApp(app));
            if (!opened) {
                String res = JarvisAppLauncher.openByName(ctx, app);
                opened = (res != null && !res.toLowerCase().contains("não encontrei"));
            }
            if (!opened) {
                postAck(ctx, reqId, "ERR:Não encontrei o aplicativo '" + app + "' instalado no Galaxy S25.");
                return;
            }
            new Thread(() -> {
                waitAppReady(acc, 2200);
                JarvisAccessibilityService liveAcc = JarvisAccessibilityService.instance;
                if (liveAcc == null) {
                    postAck(ctx, reqId, "ERR:Abri " + app + ", mas a Acessibilidade do JARVIS Core está desativada.");
                    return;
                }
                String screenTxt = liveAcc.readScreenText();
                postAck(ctx, reqId, "TEXT:" + screenTxt);
            }).start();
            return;
        }
        if ("open_and_search".equals(action)) {
            String app = obj.optString("app", "").trim();
            String txt = obj.optString("text", "").trim();
            boolean opened = (acc != null && acc.launchApp(app));
            if (!opened) {
                String res = JarvisAppLauncher.openByName(ctx, app);
                opened = (res != null && !res.toLowerCase().contains("não encontrei"));
            }
            if (!opened) {
                postAck(ctx, reqId, "ERR:Não encontrei o aplicativo '" + app + "' instalado no Galaxy S25.");
                return;
            }
            new Thread(() -> {
                waitAppReady(acc, 2000);
                JarvisAccessibilityService liveAcc = JarvisAccessibilityService.instance;
                boolean ok = (liveAcc != null && liveAcc.inputTextAndSearch(txt, true));
                postAck(ctx, reqId, ok ? "ACK:Abri " + app + " e pesquisei por '" + txt + "'." : "ERR:Abri " + app + ", mas a barra de pesquisa não respondeu para '" + txt + "'.");
            }).start();
            return;
        }
        if ("open_app".equals(action)) {
            String app = obj.optString("app", obj.optString("text", "")).trim();
            if (acc != null && acc.launchApp(app)) {
                postAck(ctx, reqId, "ACK:Aplicativo '" + app + "' aberto.");
                return;
            }
            String res = JarvisAppLauncher.openByName(ctx, app);
            postAck(ctx, reqId, "ACK:" + (res != null ? res : "Não consegui abrir " + app));
            return;
        }

        if (acc == null) {
            postAck(ctx, reqId, "ERR:A Acessibilidade do JARVIS está desativada neste aparelho. Ative em Configurações > Acessibilidade > JARVIS Core.");
            return;
        }

        if ("read_screen".equals(action)) {
            postAck(ctx, reqId, "TEXT:" + acc.readScreenText());
            return;
        }
        if ("click_text".equals(action)) {
            String target = obj.optString("text", "");
            boolean ok = acc.clickByText(target);
            postAck(ctx, reqId, ok ? "ACK:Cliquei em " + target + "." : "ERR:Não encontrei '" + target + "' clicável na tela.");
            return;
        }
        if ("click_index".equals(action)) {
            int idx = obj.optInt("index", 1);
            boolean ok = acc.clickByIndex(idx);
            postAck(ctx, reqId, ok ? "ACK:Cliquei no elemento #" + idx + "." : "ERR:Índice #" + idx + " não disponível; execute read_screen antes.");
            return;
        }
        if ("tap_percent".equals(action)) {
            float x = (float) obj.optDouble("xPct", 50.0);
            float y = (float) obj.optDouble("yPct", 50.0);
            boolean ok = acc.tapPercent(x, y);
            postAck(ctx, reqId, ok ? "ACK:Toque executado." : "ERR:Falha ao tocar na coordenada.");
            return;
        }
        if ("scroll".equals(action)) {
            acc.scrollScreen(obj.optString("direction", "down"));
            postAck(ctx, reqId, "ACK:Tela rolada.");
            return;
        }
        if ("type_text".equals(action) || "type_and_search".equals(action)) {
            String txt = obj.optString("text", "");
            boolean submit = "type_and_search".equals(action);
            boolean ok = acc.inputText(txt, submit);
            postAck(ctx, reqId, ok ? "ACK:Texto '" + txt + "' inserido." : "ERR:Nenhum campo editável encontrado na tela.");
            return;
        }
        if ("global".equals(action)) {
            String key = obj.optString("key", "back");
            int code = AccessibilityService.GLOBAL_ACTION_BACK;
            if ("home".equals(key)) code = AccessibilityService.GLOBAL_ACTION_HOME;
            else if ("recents".equals(key)) code = AccessibilityService.GLOBAL_ACTION_RECENTS;
            else if ("notifications".equals(key)) code = AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS;
            acc.performGlobalAction(code);
            postAck(ctx, reqId, "ACK:Navegação executada.");
        }
    }

    private static String searchLocalFiles(String query) {
        String q = norm(query);
        File root = Environment.getExternalStorageDirectory();
        String[] folders = new String[]{
            "Download", "Documents",
            "Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Documents",
            "WhatsApp/Media/WhatsApp Documents", "Pictures"
        };
        List<String> found = new ArrayList<>();
        for (String rel : folders) {
            scanDir(new File(root, rel), q, found, 0);
            if (found.size() >= 12) break;
        }
        if (found.isEmpty()) {
            return "Nenhum arquivo encontrado para '" + query + "'. Verifique se a permissão 'Acesso a todos os arquivos' está ativada para o JARVIS.";
        }
        return "Arquivos encontrados (" + found.size() + "): " + String.join(" | ", found);
    }

    private static void scanDir(File dir, String q, List<String> out, int depth) {
        if (dir == null || !dir.exists() || !dir.isDirectory() || depth > 3 || out.size() >= 12) return;
        File[] list = dir.listFiles();
        if (list == null) return;
        for (File f : list) {
            if (out.size() >= 12) break;
            if (f.isDirectory()) scanDir(f, q, out, depth + 1);
            else if (q.isEmpty() || norm(f.getName()).contains(q)) {
                out.add(f.getName() + " [" + f.getAbsolutePath() + "]");
            }
        }
    }

    private static String openLocalFile(Context ctx, String path) {
        try {
            File f = new File(path);
            if (!f.exists()) return "Arquivo não encontrado em " + path;
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", f);
            String ext = MimeTypeMap.getFileExtensionFromUrl(f.getName());
            String mime = ext != null ? MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT)) : "*/*";
            if (mime == null) mime = "*/*";
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, mime);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            ctx.startActivity(i);
            return "Abrindo arquivo " + f.getName() + ".";
        } catch (Exception e) {
            return "Não foi possível abrir o arquivo: " + e.getMessage();
        }
    }




    private static void waitAppReady(JarvisAccessibilityService acc, long maxMs) {
        String prevPkg = (acc != null) ? acc.getActiveForegroundPackage() : "";
        long deadline = System.currentTimeMillis() + maxMs;
        try { Thread.sleep(350); } catch (Exception ignored) {}
        while (System.currentTimeMillis() < deadline) {
            JarvisAccessibilityService live = JarvisAccessibilityService.instance;
            if (live != null) {
                String cur = live.getActiveForegroundPackage();
                if (cur != null && !cur.isEmpty() && !cur.equals(prevPkg) && !"com.matheus.jarvis".equals(cur)) {
                    try { Thread.sleep(300); } catch (Exception ignored) {}
                    return;
                }
            }
            try { Thread.sleep(180); } catch (Exception ignored) {}
        }
    }

    private static void postAck(String requestId, String payload) {
        postAck(appCtx, requestId, payload);
    }

    private static void postAck(Context ctx, String requestId, String payload) {
        if (requestId == null || requestId.isEmpty()) return;
        final Context useCtx = (ctx != null) ? ctx.getApplicationContext() : appCtx;
        try {
            JSONObject wsAck = new JSONObject();
            wsAck.put("type", "ui_ack");
            wsAck.put("requestId", requestId);
            wsAck.put("result", payload);
            if (DeviceCommandExecutor.sendWsJson(wsAck)) return;
        } catch (Exception ignored) {}
        new Thread(() -> {
            try {
                String devId = "phone_galaxy_s25_2591";
                String devToken = "";
                if (useCtx != null) {
                    try {
                        Class<?> idCls = Class.forName("com.matheus.jarvis.JarvisDeviceIdentity");
                        Object dId = idCls.getMethod("getDeviceId", Context.class).invoke(null, useCtx);
                        if (dId != null && !dId.toString().isEmpty()) devId = dId.toString();
                        Object dTok = idCls.getMethod("getDeviceToken", Context.class).invoke(null, useCtx);
                        if (dTok != null) devToken = dTok.toString();
                    } catch (Exception ignored) {
                        android.content.SharedPreferences sp = useCtx.getSharedPreferences("jarvis_device_identity", Context.MODE_PRIVATE);
                        devId = sp.getString("device_id", devId);
                        devToken = sp.getString("device_token", "");
                    }
                }
                HttpURLConnection c = (HttpURLConnection) new URL("https://163.176.111.18/api/v1/sensory/frame").openConnection();
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("x-device-id", devId);
                if (devToken != null && !devToken.isEmpty()) c.setRequestProperty("x-device-token", devToken);
                c.setConnectTimeout(3000);
                c.setReadTimeout(3000);
                c.setDoOutput(true);
                JSONObject b = new JSONObject();
                b.put("requestId", requestId);
                b.put("deviceId", devId);
                if (devToken != null && !devToken.isEmpty()) b.put("deviceToken", devToken);
                b.put("imageBase64", payload);
                try (OutputStream os = c.getOutputStream()) { os.write(b.toString().getBytes("UTF-8")); }
                c.getResponseCode();
                c.disconnect();
            } catch (Exception ignored) {}
        }).start();
    }

}
