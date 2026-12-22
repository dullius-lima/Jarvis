package com.matheus.jarvis;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Intent;
import android.graphics.Path;
import android.os.Build;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.text.Normalizer;
import java.util.List;
import java.util.Locale;

public class JarvisAccessibilityService extends AccessibilityService {
    public static JarvisAccessibilityService instance;
    private final java.util.List<android.graphics.Rect> lastInteractiveBounds = new java.util.ArrayList<>();
    private boolean lastProtectedState = false;

    @Override public void onServiceConnected() { super.onServiceConnected(); instance = this; }

    private long lastPasswordScanMs = 0L;
    private long lastRecordingScanMs = 0L;

    @Override
    public void onAccessibilityEvent(AccessibilityEvent e) {
        if (e == null) return;
        int type = e.getEventType();
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            CharSequence pkgCs = e.getPackageName();
            if (pkgCs != null) {
                String pkgStr = pkgCs.toString();
                SensitiveAppGuard.updateForegroundPackage(pkgStr);
                String lowPkg = pkgStr.toLowerCase(Locale.ROOT);
                if (!"com.matheus.jarvis".equals(lowPkg) && (
                        lowPkg.contains("voicenote") || lowPkg.contains("soundrecorder") ||
                        lowPkg.contains("voicerecorder") || lowPkg.contains("incallui") ||
                        lowPkg.contains("dialer") || lowPkg.contains("meet") ||
                        lowPkg.contains("zoom") || lowPkg.contains("teams") ||
                        lowPkg.contains("videos") || lowPkg.contains("googlequicksearchbox")
                )) {
                    JarvisVoiceService.pauseMicForExternalApp(15000L);
                }
            }
        }
        if (type == AccessibilityEvent.TYPE_VIEW_CLICKED || type == AccessibilityEvent.TYPE_VIEW_LONG_CLICKED || type == AccessibilityEvent.TYPE_VIEW_FOCUSED) {
            CharSequence pkgCs = e.getPackageName();
            String pkgStr = pkgCs != null ? pkgCs.toString() : "";
            if (!"com.matheus.jarvis".equals(pkgStr)) {
                StringBuilder meta = new StringBuilder();
                if (e.getContentDescription() != null) meta.append(e.getContentDescription()).append(' ');
                if (e.getText() != null) {
                    for (CharSequence cs : e.getText()) if (cs != null) meta.append(cs).append(' ');
                }
                try {
                    AccessibilityNodeInfo src = e.getSource();
                    if (src != null) {
                        if (src.getContentDescription() != null) meta.append(src.getContentDescription()).append(' ');
                        if (src.getText() != null) meta.append(src.getText()).append(' ');
                        if (src.getViewIdResourceName() != null) meta.append(src.getViewIdResourceName()).append(' ');
                    }
                } catch (Exception ignored) {}
                String lowMeta = norm(meta.toString());
                if (lowMeta.contains("microfone") || lowMeta.contains("mensagem de voz") ||
                    lowMeta.contains("gravar") || lowMeta.contains("gravacao") ||
                    lowMeta.contains("ditar") || lowMeta.contains("voice_note") ||
                    lowMeta.contains("voice_input") || lowMeta.contains("audio_btn") ||
                    lowMeta.contains("mic_button") || lowMeta.contains("microphone") ||
                    lowMeta.contains("falar") || lowMeta.contains("record")) {
                    JarvisVoiceService.pauseMicForExternalApp(25000L);
                }
            }
        }
        long now = System.currentTimeMillis();
        if (now - lastRecordingScanMs > 700L) {
            lastRecordingScanMs = now;
            CharSequence curPkgCs = e.getPackageName();
            String curPkg = curPkgCs != null ? curPkgCs.toString() : "";
            if (!"com.matheus.jarvis".equals(curPkg)) {
                AccessibilityNodeInfo rCheck = getRootInActiveWindow();
                if (hasActiveRecordingUi(rCheck, 0)) {
                    JarvisVoiceService.pauseMicForExternalApp(10000L);
                }
            }
        }
        if (now - lastPasswordScanMs > 300L) {
            lastPasswordScanMs = now;
            AccessibilityNodeInfo root = getRootInActiveWindow();
            SensitiveAppGuard.setPasswordFieldVisible(containsPasswordField(root, 0));
        }
        boolean nowProtected = SensitiveAppGuard.isProtectedNow();
        if (nowProtected != lastProtectedState) {
            lastProtectedState = nowProtected;
            JarvisFloatingOrbManager.setSuspendedForSecurity(this, nowProtected);
            JarvisVoiceService.onSecurityLockChanged(nowProtected);
        }
    }

    
    private boolean hasActiveRecordingUi(AccessibilityNodeInfo n, int depth) {
        if (n == null || depth > 7) return false;
        StringBuilder sb = new StringBuilder();
        if (n.getText() != null) sb.append(n.getText()).append(' ');
        if (n.getContentDescription() != null) sb.append(n.getContentDescription()).append(' ');
        if (n.getViewIdResourceName() != null) sb.append(n.getViewIdResourceName()).append(' ');
        String low = norm(sb.toString());
        if (low.contains("deslize para cancelar") || low.contains("pausar gravacao") ||
            low.contains("cancelar gravacao") || low.contains("parar gravacao") ||
            low.contains("gravando audio") || low.contains("stop recording") ||
            low.contains("voice_note_slide_to_cancel") || low.contains("voice_note_cancel") ||
            low.contains("voice_note_pause") || low.contains("recording_indicator")) {
            return true;
        }
        int cnt = Math.min(n.getChildCount(), 16);
        for (int i = 0; i < cnt; i++) {
            if (hasActiveRecordingUi(n.getChild(i), depth + 1)) return true;
        }
        return false;
    }

    private boolean containsPasswordField(AccessibilityNodeInfo n, int depth) {
        if (n == null || depth > 8) return false;
        if (n.isPassword()) return true;
        for (int i = 0; i < n.getChildCount(); i++) {
            if (containsPasswordField(n.getChild(i), depth + 1)) return true;
        }
        return false;
    }

    @Override public void onInterrupt() {}
    @Override public void onDestroy() { instance = null; super.onDestroy(); }

    private static String norm(String s) {
        if (s == null) return "";
        return Normalizer.normalize(s.toLowerCase(Locale.ROOT), Normalizer.Form.NFD)
            .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
            .replaceAll("\\s+", " ")
            .trim();
    }

    public boolean clickByText(String target) {
        if (SensitiveAppGuard.isProtectedNow()) return false;
        AccessibilityNodeInfo root = getTargetAppRoot();
        if (root == null || target == null || target.trim().isEmpty()) return false;
        List<AccessibilityNodeInfo> nodes = root.findAccessibilityNodeInfosByText(target);
        for (AccessibilityNodeInfo n : nodes) {
            if (clickSelfOrParent(n)) return true;
        }
        AccessibilityNodeInfo fallback = findByTextOrDesc(root, norm(target), 0);
        return fallback != null && clickSelfOrParent(fallback);
    }

    private boolean clickSelfOrParent(AccessibilityNodeInfo n) {
        AccessibilityNodeInfo cur = n;
        while (cur != null) {
            if (cur.isClickable() && cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true;
            cur = cur.getParent();
        }
        if (n != null) {
            android.graphics.Rect r = new android.graphics.Rect();
            n.getBoundsInScreen(r);
            if (!r.isEmpty() && r.centerX() > 0 && r.centerY() > 0) {
                return tapXY(r.centerX(), r.centerY());
            }
        }
        return false;
    }

    private AccessibilityNodeInfo findByTextOrDesc(AccessibilityNodeInfo n, String q, int d) {
        if (n == null || d > 16) return null;
        String t = norm(n.getText() != null ? n.getText().toString() : "");
        String cd = norm(n.getContentDescription() != null ? n.getContentDescription().toString() : "");
        if ((!t.isEmpty() && t.contains(q)) || (!cd.isEmpty() && cd.contains(q))) return n;
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo found = findByTextOrDesc(n.getChild(i), q, d + 1);
            if (found != null) return found;
        }
        return null;
    }

    private AccessibilityNodeInfo findFirstEditable(AccessibilityNodeInfo n, int d) {
        if (n == null || d > 16) return null;
        if (n.isEditable() || (n.getClassName() != null && n.getClassName().toString().contains("EditText"))) {
            return n;
        }
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo found = findFirstEditable(n.getChild(i), d + 1);
            if (found != null) return found;
        }
        return null;
    }



    public String dumpScreenText() {
        if (SensitiveAppGuard.isProtectedNow()) return "Bloqueado por segurança: aplicativo bancário/protegido ativo.";
        String txt = readScreenText();
        return txt.isEmpty() ? "Tela vazia ou inacessível." : txt;
    }

    public boolean tapXY(float x, float y) {
        if (SensitiveAppGuard.isProtectedNow()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        Path path = new Path();
        path.moveTo(x, y);
        GestureDescription.Builder b = new GestureDescription.Builder();
        b.addStroke(new GestureDescription.StrokeDescription(path, 0, 80));
        return dispatchGesture(b.build(), null, null);
    }

    public boolean tapPercent(float xPct, float yPct) {
        if (SensitiveAppGuard.isProtectedNow()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        float x = Math.max(1f, Math.min(dm.widthPixels - 1f, (xPct / 100f) * dm.widthPixels));
        float y = Math.max(1f, Math.min(dm.heightPixels - 1f, (yPct / 100f) * dm.heightPixels));
        return tapXY(x, y);
    }

    public boolean scrollScreen(String direction) {
        if (SensitiveAppGuard.isProtectedNow()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int x1 = dm.widthPixels / 2, y1 = (int)(dm.heightPixels * 0.72);
        int x2 = x1, y2 = (int)(dm.heightPixels * 0.28);
        if ("up".equalsIgnoreCase(direction)) {
            y1 = (int)(dm.heightPixels * 0.28); y2 = (int)(dm.heightPixels * 0.72);
        } else if ("left".equalsIgnoreCase(direction)) {
            x1 = (int)(dm.widthPixels * 0.80); x2 = (int)(dm.widthPixels * 0.20); y1 = y2 = dm.heightPixels / 2;
        } else if ("right".equalsIgnoreCase(direction)) {
            x1 = (int)(dm.widthPixels * 0.20); x2 = (int)(dm.widthPixels * 0.80); y1 = y2 = dm.heightPixels / 2;
        }
        Path path = new Path();
        path.moveTo(x1, y1);
        path.lineTo(x2, y2);
        GestureDescription.Builder b = new GestureDescription.Builder();
        b.addStroke(new GestureDescription.StrokeDescription(path, 0, 260));
        return dispatchGesture(b.build(), null, null);
    }


















    private AccessibilityNodeInfo getTargetAppRoot() {
        try {
            if (android.os.Build.VERSION.SDK_INT >= 21) {
                java.util.List<android.view.accessibility.AccessibilityWindowInfo> ws = getWindows();
                if (ws != null) {
                    AccessibilityNodeInfo best = null;
                    int bestScore = -1;
                    for (android.view.accessibility.AccessibilityWindowInfo w : ws) {
                        if (w == null || w.getType() != android.view.accessibility.AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                        AccessibilityNodeInfo r = w.getRoot();
                        if (r == null) continue;
                        CharSequence pkg = r.getPackageName();
                        if (pkg != null && "com.matheus.jarvis".equals(pkg.toString())) continue;
                        int score = w.getLayer() + (w.isActive() ? 1000 : 0) + (w.isFocused() ? 500 : 0);
                        if (score > bestScore) { bestScore = score; best = r; }
                    }
                    if (best != null) return best;
                }
            }
        } catch (Exception ignored) {}
        return getRootInActiveWindow();
    }

    public String getActiveForegroundPackage() {
        try {
            AccessibilityNodeInfo r = getTargetAppRoot();
            if (r != null && r.getPackageName() != null) return r.getPackageName().toString();
        } catch (Exception ignored) {}
        return SensitiveAppGuard.getCurrentPackage();
    }

    public boolean clickByIndex(int oneBasedIndex) {
        if (SensitiveAppGuard.isProtectedNow()) return false;
        synchronized (lastInteractiveBounds) {
            int idx = oneBasedIndex - 1;
            if (idx < 0 || idx >= lastInteractiveBounds.size()) return false;
            android.graphics.Rect r = lastInteractiveBounds.get(idx);
            if (r == null || r.isEmpty()) return false;
            return tapXY(r.centerX(), r.centerY());
        }
    }

    public String readScreenText() {
        if (SensitiveAppGuard.isProtectedNow()) return "";
        StringBuilder sb = new StringBuilder();
        synchronized (lastInteractiveBounds) { lastInteractiveBounds.clear(); }
        AccessibilityNodeInfo root = getTargetAppRoot();
        if (root != null) {
            if (root.getPackageName() != null) sb.append("[APP:").append(root.getPackageName()).append("] ");
            collect(root, sb, 0);
        }
        return SensitiveAppGuard.sanitizeSensitiveText(sb.toString(), false);
    }

    private void collect(AccessibilityNodeInfo n, StringBuilder sb, int d) {
        if (n == null || d > 18 || sb.length() > 3500) return;
        if (!n.isVisibleToUser()) return;
        boolean interactive = n.isClickable() || n.isEditable();
        CharSequence txt = n.getText();
        CharSequence desc = n.getContentDescription();
        String label = (txt != null && txt.length() > 0) ? txt.toString().trim()
            : ((desc != null && desc.length() > 0) ? desc.toString().trim() : "");

        if (label.isEmpty() && interactive && n.getViewIdResourceName() != null) {
            String vid = n.getViewIdResourceName();
            int slash = vid.lastIndexOf('/');
            String shortId = (slash >= 0 && slash + 1 < vid.length()) ? vid.substring(slash + 1) : vid;
            if (shortId.matches(".*(search|send|play|pause|next|prev|back|close|menu|more|call|mic|cam|like|share|add|edit|done|ok|confirm).*")) {
                label = "#" + shortId;
            }
        }

        if (!label.isEmpty()) {
            String tag = "";
            if (interactive) {
                try {
                    DisplayMetrics dm = getResources().getDisplayMetrics();
                    android.graphics.Rect r = new android.graphics.Rect();
                    n.getBoundsInScreen(r);
                    if (!r.isEmpty() && dm.widthPixels > 0 && dm.heightPixels > 0) {
                        int num;
                        synchronized (lastInteractiveBounds) {
                            lastInteractiveBounds.add(new android.graphics.Rect(r));
                            num = lastInteractiveBounds.size();
                        }
                        int xp = Math.max(1, Math.min(99, Math.round((r.centerX() * 100f) / dm.widthPixels)));
                        int yp = Math.max(1, Math.min(99, Math.round((r.centerY() * 100f) / dm.heightPixels)));
                        String kind = n.isEditable() ? "CAMPO" : (label.startsWith("#") ? "ICON" : "BTN");
                        tag = "[" + num + ":" + kind + "@(" + xp + "%," + yp + "%)] ";
                    }
                } catch (Exception ignored) {}
            }
            sb.append(tag).append(label).append(" | ");
        }
        int c = n.getChildCount();
        for (int i = 0; i < c; i++) {
            AccessibilityNodeInfo ch = n.getChild(i);
            if (ch != null) collect(ch, sb, d + 1);
        }
    }

    public boolean launchApp(String name) {
        if (name == null || name.trim().isEmpty()) return false;
        String q = java.text.Normalizer.normalize(name.toLowerCase(java.util.Locale.ROOT), java.text.Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
                .replaceAll("^(o|a|meu|minha)\\s+", "")
                .replaceAll("\\s+(para mim|pra mim|por favor|agora)$", "")
                .trim();
        if (q.equals("zap") || q.equals("whats") || q.contains("wathapp") || q.contains("wattsapp") || q.contains("whatapp") || q.contains("watsapp")) q = "whatsapp";
        if (q.equals("insta")) q = "instagram";
        if (q.equals("yt")) q = "youtube";
        if (q.equals("gogle") || q.equals("guugle")) q = "google";

        android.content.pm.PackageManager pm = getPackageManager();
        java.util.List<android.content.pm.ApplicationInfo> apps = pm.getInstalledApplications(android.content.pm.PackageManager.GET_META_DATA);
        String exactPkg = null;
        String partialPkg = null;
        for (android.content.pm.ApplicationInfo app : apps) {
            android.content.Intent launch = pm.getLaunchIntentForPackage(app.packageName);
            if (launch == null) continue;
            String label = java.text.Normalizer.normalize(pm.getApplicationLabel(app).toString().toLowerCase(java.util.Locale.ROOT), java.text.Normalizer.Form.NFD)
                    .replaceAll("\\p{InCombiningDiacriticalMarks}+", "").trim();
            String pkgLow = app.packageName.toLowerCase(java.util.Locale.ROOT);
            if (label.equals(q) || (q.equals("google") && pkgLow.equals("com.google.android.googlequicksearchbox"))) {
                exactPkg = app.packageName;
                break;
            }
            if (partialPkg == null && label.contains(q)) {
                partialPkg = app.packageName;
            }
        }
        String bestPkg = exactPkg != null ? exactPkg : partialPkg;
        if (bestPkg == null) return false;
        android.content.Intent li = pm.getLaunchIntentForPackage(bestPkg);
        if (li == null) return false;
        li.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK | android.content.Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        startActivity(li);
        return true;
    }

    private AccessibilityNodeInfo findEditableNode(AccessibilityNodeInfo n, int d) {
        if (n == null || d > 16) return null;
        if (n.isEditable()) return n;
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo r = findEditableNode(n.getChild(i), d + 1);
            if (r != null) return r;
        }
        return null;
    }

    private boolean clickSearchTrigger(AccessibilityNodeInfo n, int d) {
        if (n == null || d > 16) return false;
        String t = n.getText() != null ? n.getText().toString().toLowerCase() : "";
        String desc = n.getContentDescription() != null ? n.getContentDescription().toString().toLowerCase() : "";
        String combined = t + " " + desc;
        if (combined.contains("pesquis") || combined.contains("search") || combined.contains("digite") || combined.contains("endere")) {
            AccessibilityNodeInfo cur = n;
            while (cur != null) {
                if (cur.isClickable()) return cur.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                cur = cur.getParent();
            }
        }
        for (int i = 0; i < n.getChildCount(); i++) {
            if (clickSearchTrigger(n.getChild(i), d + 1)) return true;
        }
        return false;
    }

    public boolean inputText(String txt) {
        return inputText(txt, false);
    }

    public boolean typeInFocused(String txt) {
        return inputText(txt, false);
    }

    public boolean inputTextAndSearch(String txt, boolean submitSearch) {
        return inputText(txt, submitSearch);
    }

    public boolean inputText(String txt, boolean submitSearch) {
        if (SensitiveAppGuard.isProtectedNow() || txt == null) return false;
        AccessibilityNodeInfo root = getTargetAppRoot();
        if (root == null) return false;
        AccessibilityNodeInfo target = findEditableNode(root, 0);
        if (target == null) {
            if (clickSearchTrigger(root, 0)) {
                try { Thread.sleep(650); } catch (Exception ignored) {}
                root = getTargetAppRoot();
                if (root != null) {
                    target = findEditableNode(root, 0);
                }
            }
        }
        if (target == null) return false;
        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
        target.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        android.os.Bundle b = new android.os.Bundle();
        b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, txt);
        boolean ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b);
        if (ok && submitSearch && android.os.Build.VERSION.SDK_INT >= 30) {
            try { Thread.sleep(250); } catch (Exception ignored) {}
            target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
        }
        return ok;
    }

}
