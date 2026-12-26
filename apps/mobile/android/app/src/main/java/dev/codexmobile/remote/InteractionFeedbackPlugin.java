package dev.codexmobile.remote;

import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.view.View;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "InteractionFeedback")
public class InteractionFeedbackPlugin extends Plugin {
    @PluginMethod
    public void success(PluginCall call) {
        final var activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        final String action = call.getString("action");
        activity.runOnUiThread(() -> {
            try {
                if (activity.isFinishing() || activity.isDestroyed() || !activity.hasWindowFocus()) return;
                View view = getBridge().getWebView();
                if (view == null || !view.isShown() || !view.isHapticFeedbackEnabled()) return;
                int effect = HapticFeedbackConstants.VIRTUAL_KEY;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && "switch".equals(action)) {
                    effect = HapticFeedbackConstants.CONFIRM;
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                    effect = HapticFeedbackConstants.TEXT_HANDLE_MOVE;
                }
                // No override flags: platform touch-feedback settings remain authoritative.
                view.performHapticFeedback(effect);
            } catch (RuntimeException ignored) {
                // A disconnected view or vendor haptics service must never fail a completed action.
            } finally {
                call.resolve();
            }
        });
    }
}
