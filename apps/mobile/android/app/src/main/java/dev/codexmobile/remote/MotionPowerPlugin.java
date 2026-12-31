package dev.codexmobile.remote;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.os.Build;
import android.os.PowerManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Optional hints for motion and connection timing. Never forward the broadcast or battery level. */
@CapacitorPlugin(name = "MotionPower")
public class MotionPowerPlugin extends Plugin {
    private BroadcastReceiver receiver;
    private JSObject last;

    static boolean lowBattery(Intent battery) {
        if (battery == null || !battery.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true)) return false;
        int level = battery.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
        int scale = battery.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
        if (level < 0 || scale <= 0 || level * 5L > scale) return false;
        int status = battery.getIntExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_UNKNOWN);
        if (status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL) return false;
        return status == BatteryManager.BATTERY_STATUS_DISCHARGING || status == BatteryManager.BATTERY_STATUS_NOT_CHARGING
            || battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) == 0;
    }

    private JSObject snapshot(Intent battery) {
        boolean saver = false;
        boolean low = false;
        try {
            PowerManager manager = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            saver = manager != null && manager.isPowerSaveMode();
        } catch (RuntimeException ignored) { /* An unavailable service must not block the other hint. */ }
        try {
            // A null receiver reads the current sticky value without subscribing.
            if (battery == null) battery = getContext().registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            low = lowBattery(battery);
        } catch (RuntimeException ignored) { /* Some devices do not expose battery state. */ }
        JSObject state = new JSObject();
        state.put("saver", saver);
        state.put("low", low);
        return state;
    }

    @PluginMethod public void getState(PluginCall call) {
        try { call.resolve(snapshot(null)); }
        catch (RuntimeException ignored) { /* The WebView may have closed while the call was queued. */ }
    }

    @PluginMethod public void setLaunchAppearance(PluginCall call) {
        // Read WebView state on the main thread. No generic JS interface,
        // arbitrary preference key or method for reading stored data.
        getBridge().executeOnMainThread(() -> {
            try {
                var view = getBridge().getWebView();
                if (!LaunchAppearance.localPage(getBridge().getLocalUrl(), view.getUrl())) {
                    call.reject("Unavailable for this document.");
                    return;
                }
                LaunchAppearance next = LaunchAppearance.remember(getContext(), call.getString("theme"),
                    call.getString("mode"), call.getString("sunrise"), call.getString("sunset"), call.getString("color"));
                next.paint(getActivity(), view);
                call.resolve();
            } catch (RuntimeException ignored) {
                call.reject("Launch appearance unavailable.");
            }
        });
    }

    private void publish(Intent battery) {
        JSObject state = snapshot(battery);
        if (last != null && last.optBoolean("saver") == state.optBoolean("saver")
            && last.optBoolean("low") == state.optBoolean("low")) return;
        try {
            notifyListeners("change", state);
            last = state;
        } catch (RuntimeException ignored) { /* The bridge may already be detached. */ }
    }

    @Override protected void handleOnResume() {
        if (receiver != null) return;
        IntentFilter filter = new IntentFilter(Intent.ACTION_BATTERY_CHANGED);
        filter.addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED);
        receiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (receiver != this || intent == null) return;
                publish(Intent.ACTION_BATTERY_CHANGED.equals(intent.getAction()) ? intent : null);
            }
        };
        Intent battery = null;
        try {
            battery = Build.VERSION.SDK_INT >= 33
                ? getContext().registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
                : getContext().registerReceiver(receiver, filter);
        } catch (RuntimeException ignored) { receiver = null; }
        publish(battery);
    }

    private void stopWatching() {
        BroadcastReceiver old = receiver;
        receiver = null;
        if (old == null) return;
        try { getContext().unregisterReceiver(old); }
        catch (RuntimeException ignored) { /* Already unregistered by the activity. */ }
    }

    @Override protected void handleOnPause() { stopWatching(); }
    @Override protected void handleOnStop() { stopWatching(); }
    @Override protected void handleOnDestroy() { stopWatching(); }
}
