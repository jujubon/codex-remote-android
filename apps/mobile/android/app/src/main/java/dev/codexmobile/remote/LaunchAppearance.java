package dev.codexmobile.remote;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.view.Window;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import java.net.URI;
import java.util.Calendar;

/** Only the launch canvas. Web content, artwork and account data stay out of this cache. */
final class LaunchAppearance {
    private static final String PREFS = "rovedock_launch_appearance";
    private static final int LIGHT = 0xfff7f6fa, DARK = 0xff101218;
    private final boolean dark;
    final int color;

    private LaunchAppearance(boolean dark, int cached) {
        this.dark = dark;
        color = suitable(cached, dark) ? cached : (dark ? DARK : LIGHT);
    }

    static boolean localPage(String origin, String url) {
        if (!"https://localhost".equals(origin) || url == null) return false;
        try {
            URI page = URI.create(url);
            return "https".equals(page.getScheme()) && "localhost".equals(page.getRawAuthority())
                && ("/".equals(page.getRawPath()) || "/index.html".equals(page.getRawPath()));
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    }

    private static int minutes(String time) {
        if (time == null || !time.matches("([01][0-9]|2[0-3]):[0-5][0-9]")) return -1;
        return Integer.parseInt(time.substring(0, 2)) * 60 + Integer.parseInt(time.substring(3));
    }

    // Accept only opaque page backgrounds with good contrast against the system icons.
    private static boolean suitable(int color, boolean dark) {
        if (Color.alpha(color) != 255) return false;
        int r = Color.red(color), g = Color.green(color), b = Color.blue(color);
        return dark ? Math.max(r, Math.max(g, b)) <= 80 : Math.min(r, Math.min(g, b)) >= 200;
    }

    static LaunchAppearance remember(Context context, String theme, String mode, String sunrise, String sunset, String hex) {
        boolean dark = "dark".equals(mode);
        boolean clock = "clock".equals(theme);
        int day = minutes(sunrise), night = minutes(sunset);
        if ((!dark && !"light".equals(mode)) || (!clock && !"system".equals(theme) && !mode.equals(theme))
            || (clock && (day < 0 || night < 0 || day == night))
            || hex == null || !hex.matches("#[0-9a-fA-F]{6}")) throw new IllegalArgumentException();
        int rgb = Color.parseColor(hex);
        if (!suitable(rgb, dark)) throw new IllegalArgumentException();
        SharedPreferences.Editor edit = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("theme", theme).putInt("color", rgb);
        if (clock) edit.putInt("day", day).putInt("night", night);
        else edit.remove("day").remove("night");
        edit.apply();
        return new LaunchAppearance(dark, rgb);
    }

    static LaunchAppearance load(Context context) {
        boolean systemDark = (context.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
            == Configuration.UI_MODE_NIGHT_YES;
        Calendar now = Calendar.getInstance();
        return read(context, systemDark, now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE));
    }

    static LaunchAppearance read(Context context, boolean systemDark, int now) {
        // Same clock boundaries as scenes.ts. A saved background of the opposite
        // brightness is discarded if the user opens the app after a transition.
        boolean dark = now < 420 || now >= 1140;
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String theme = prefs.getString("theme", "clock");
            if ("system".equals(theme)) dark = systemDark;
            else if ("dark".equals(theme) || "light".equals(theme)) dark = "dark".equals(theme);
            else {
                int day = prefs.getInt("day", 420), night = prefs.getInt("night", 1140);
                if (day >= 0 && day < 1440 && night >= 0 && night < 1440 && day != night) {
                    dark = day < night ? now < day || now >= night : now >= night && now < day;
                }
            }
            return new LaunchAppearance(dark, prefs.getInt("color", 0));
        } catch (RuntimeException unavailable) {
            return new LaunchAppearance(dark, 0);
        }
    }

    void paint(Activity activity, WebView webView) {
        if (activity.isFinishing() || activity.isDestroyed()) return;
        Window window = activity.getWindow();
        webView.setBackgroundColor(color);
        window.getDecorView().setBackgroundColor(color);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
    }
}
