package com.matheus.jarvis;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Path;
import android.os.Bundle;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Map;

public class JarvisAccessibilityService extends AccessibilityService {
    public static JarvisAccessibilityService instance;
    private String lastPkg = "";
    private long lastPkgAt = 0L;

    @Override public void onServiceConnected() { super.onServiceConnected(); instance = this; }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null || event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return;
        CharSequence pkgCs = event.getPackageName();
        if (pkgCs == null) return;
        String pkg = pkgCs.toString();
        if (pkg.isEmpty() || "com.matheus.jarvis".equals(pkg) || pkg.contains("systemui") || pkg.contains("inputmethod")) return;
        long now = System.currentTimeMillis();
        if (pkg.equals(lastPkg) && (now - lastPkgAt < 15000L)) return;
        lastPkg = pkg;
        lastPkgAt = now;
        try {
            int hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
            String key = pkg + "@" + String.format("%02dh", hour);
            SharedPreferences sp = getSharedPreferences("jarvis_watch_usage", Context.MODE_PRIVATE);
            sp.edit().putInt(key, sp.getInt(key, 0) + 1).apply();
        } catch (Exception ignored) {}
    }

    public static JSONArray exportLearnedUsage(Context ctx) {
        JSONArray arr = new JSONArray();
        try {
            SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences("jarvis_watch_usage", Context.MODE_PRIVATE);
            for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
                String[] parts = String.valueOf(e.getKey()).split("@");
                JSONObject o = new JSONObject();
                o.put("packageName", parts[0]);
                o.put("hourSlot", parts.length > 1 ? parts[1] : "00h");
                o.put("count", e.getValue() instanceof Number ? ((Number) e.getValue()).intValue() : 1);
                arr.put(o);
            }
        } catch (Exception ignored) {}
        return arr;
    }

    @Override public void onInterrupt() {}
    @Override public void onDestroy() { super.onDestroy(); instance = null; }

    public String dumpScreenText() {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return "";
        List<String> items = new ArrayList<>();
        collectText(root, items);
        return String.join(" | ", items);
    }

    private void collectText(AccessibilityNodeInfo node, List<String> out) {
        if (node == null) return;
        if (node.getText() != null && node.getText().length() > 0) out.add(node.getText().toString());
        else if (node.getContentDescription() != null && node.getContentDescription().length() > 0) out.add(node.getContentDescription().toString());
        for (int i = 0; i < node.getChildCount(); i++) collectText(node.getChild(i), out);
    }

    public boolean clickByText(String target) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null || target == null) return false;
        for (AccessibilityNodeInfo node : root.findAccessibilityNodeInfosByText(target)) {
            AccessibilityNodeInfo cur = node;
            while (cur != null) {
                if (cur.isClickable()) return cur.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                cur = cur.getParent();
            }
        }
        return false;
    }

    public boolean typeInFocused(String text) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;
        AccessibilityNodeInfo focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (focused == null) return false;
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
        return focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
    }

    public boolean scrollScreen(String direction) {
        int w = getResources().getDisplayMetrics().widthPixels;
        int h = getResources().getDisplayMetrics().heightPixels;
        Path p = new Path();
        if ("up".equalsIgnoreCase(direction)) { p.moveTo(w * 0.5f, h * 0.25f); p.lineTo(w * 0.5f, h * 0.80f); }
        else if ("left".equalsIgnoreCase(direction)) { p.moveTo(w * 0.80f, h * 0.5f); p.lineTo(w * 0.20f, h * 0.5f); }
        else if ("right".equalsIgnoreCase(direction)) { p.moveTo(w * 0.20f, h * 0.5f); p.lineTo(w * 0.80f, h * 0.5f); }
        else { p.moveTo(w * 0.5f, h * 0.80f); p.lineTo(w * 0.5f, h * 0.25f); }
        GestureDescription.Builder b = new GestureDescription.Builder();
        b.addStroke(new GestureDescription.StrokeDescription(p, 0, 260));
        return dispatchGesture(b.build(), null, null);
    }

    public boolean tapXY(float x, float y) {
        Path path = new Path();
        path.moveTo(x, y);
        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(new GestureDescription.StrokeDescription(path, 0, 80));
        return dispatchGesture(builder.build(), null, null);
    }
}
