package dev.codexmobile.remote;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.ConnectivityManager;
import android.os.PowerManager;

// Hints are local. A network-change callback can always bypass the retry timer.
final class BackgroundPacing {
    private BackgroundPacing() {}

    static boolean offline(Context context) {
        try {
            ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
            return manager != null && manager.getActiveNetwork() == null;
        } catch (RuntimeException ignored) { return false; }
    }

    static boolean saving(Context context) {
        try {
            PowerManager manager = context.getSystemService(PowerManager.class);
            if (manager != null && manager.isPowerSaveMode()) return true;
        } catch (RuntimeException ignored) { /* Continue with the battery hint. */ }
        try {
            return MotionPowerPlugin.lowBattery(context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED)));
        } catch (RuntimeException ignored) { return false; }
    }

    static long retryDelay(int attempt, boolean saving, boolean offline) {
        if (offline) return 60_000L;
        return Math.min(saving ? 40_000L : 20_000L, 800L << Math.min(Math.max(attempt - 1, 0), 6));
    }
}
