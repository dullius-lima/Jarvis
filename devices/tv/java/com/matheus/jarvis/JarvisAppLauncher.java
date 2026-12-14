package com.matheus.jarvis;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import java.text.Normalizer;
import java.util.List;
import java.util.Locale;

public class JarvisAppLauncher {
    private static String norm(String s) {
        if (s == null) return "";
        return Normalizer.normalize(s.toLowerCase(Locale.ROOT), Normalizer.Form.NFD)
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
                .replaceAll("[^a-z0-9 ]", " ")
                .replaceAll("\\s+", " ")
                .trim();
    }

    private static String compact(String s) {
        return norm(s).replace(" ", "");
    }

    private static int levenshtein(String a, String b) {
        int[][] dp = new int[a.length() + 1][b.length() + 1];
        for (int i = 0; i <= a.length(); i++) dp[i][0] = i;
        for (int j = 0; j <= b.length(); j++) dp[0][j] = j;
        for (int i = 1; i <= a.length(); i++) {
            for (int j = 1; j <= b.length(); j++) {
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                dp[i][j] = Math.min(Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1), dp[i - 1][j - 1] + cost);
            }
        }
        return dp[a.length()][b.length()];
    }

    private static double similarity(String a, String b) {
        if (a.isEmpty() || b.isEmpty()) return 0.0;
        if (a.equals(b)) return 1.0;
        if (b.contains(a) || a.contains(b)) {
            return 0.88 * Math.min(a.length(), b.length()) / (double) Math.max(a.length(), b.length()) + 0.10;
        }
        int dist = levenshtein(a, b);
        return 1.0 - (dist / (double) Math.max(a.length(), b.length()));
    }

    private static Intent resolveTvLaunchIntent(PackageManager pm, String pkg) {
        Intent i = pm.getLeanbackLaunchIntentForPackage(pkg);
        if (i == null) i = pm.getLaunchIntentForPackage(pkg);
        return i;
    }

    public static String openByName(Context ctx, String spokenApp) {
        String target = norm(spokenApp);
        if (target.isEmpty()) return null;
        if (target.equals("yt") || target.equals("iu tube") || target.equals("iutube")) target = "youtube";
        if (target.equals("prime") || target.equals("amazon")) target = "prime video";
        if (target.equals("disney") || target.equals("disnei")) target = "disney";
        if (target.equals("globo") || target.equals("globo play")) target = "globoplay";
        String targetComp = compact(target);

        PackageManager pm = ctx.getPackageManager();
        List<ApplicationInfo> apps = pm.getInstalledApplications(PackageManager.GET_META_DATA);

        String bestPkg = null;
        String bestLabel = null;
        double bestScore = 0.0;

        for (ApplicationInfo app : apps) {
            Intent launch = resolveTvLaunchIntent(pm, app.packageName);
            if (launch == null) continue;
            String rawLabel = String.valueOf(pm.getApplicationLabel(app));
            String labelNorm = norm(rawLabel);
            String labelComp = compact(rawLabel);
            String pkgTail = compact(app.packageName.substring(app.packageName.lastIndexOf('.') + 1));

            double score = Math.max(
                    similarity(targetComp, labelComp),
                    Math.max(similarity(target, labelNorm), similarity(targetComp, pkgTail) * 0.90)
            );
            if (score > bestScore) {
                bestScore = score;
                bestPkg = app.packageName;
                bestLabel = rawLabel;
            }
        }

        // Aceita match fonético/fuzzy forte (>= 0.58)
        if (bestPkg != null && bestScore >= 0.58) {
            Intent launchIntent = resolveTvLaunchIntent(pm, bestPkg);
            if (launchIntent != null) {
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
                ctx.startActivity(launchIntent);
                return "Abrindo " + bestLabel + ".";
            }
        }

        // Fallback visual: tenta clicar diretamente no bloco/tile visível no painel atual da TV
        JarvisAccessibilityService acc = JarvisAccessibilityService.instance;
        if (acc != null) {
            String screenDump = acc.dumpScreenText();
            if (screenDump != null && !screenDump.isEmpty()) {
                String bestTile = null;
                double bestTileScore = 0.0;
                for (String token : screenDump.split("\\|")) {
                    String t = token.trim();
                    if (t.length() < 2 || t.length() > 42) continue;
                    double sc = similarity(targetComp, compact(t));
                    if (sc > bestTileScore) {
                        bestTileScore = sc;
                        bestTile = t;
                    }
                }
                if (bestTile != null && bestTileScore >= 0.56 && acc.clickByText(bestTile)) {
                    return "Cliquei em " + bestTile + " no painel da TV.";
                }
            }
        }

        return "Não encontrei o aplicativo " + spokenApp + " na TV.";
    }
}
