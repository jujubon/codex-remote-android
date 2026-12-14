package dev.codexmobile.remote;

import android.app.NotificationManager;
import android.os.Build;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;

@CapacitorPlugin(name = "TodoDailyReminders")
public final class TodoDailyRemindersPlugin extends Plugin {
    @PluginMethod
    public void getStatus(PluginCall call) {
        TodoDailyAlarmReceiver.ensureChannel(getContext());
        TodoDailyAlarmReceiver.syncPermissions(getContext());
        JSObject result = new JSObject();
        result.put("display", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        result.put("exact", TodoDailyAlarmReceiver.exactAllowed(getContext()));
        boolean banner = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || getContext().getSystemService(NotificationManager.class)
                .getNotificationChannel(TodoDailyAlarmReceiver.CHANNEL).getImportance() >= NotificationManager.IMPORTANCE_HIGH;
        result.put("banner", banner);
        result.put("clockMode", TodoDailyAlarmReceiver.clockMode(getContext()));
        result.put("lastDelay", TodoDailyAlarmReceiver.lastDelay(getContext()));
        result.put("restricted", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
                getContext().getSystemService(android.app.ActivityManager.class).isBackgroundRestricted());
        result.put("testAt", TodoDailyAlarmReceiver.testAt(getContext()));
        result.put("testReceived", TodoDailyAlarmReceiver.testReceived(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void setClockMode(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled"));
        if (enabled && !TodoDailyAlarmReceiver.exactAllowed(getContext())) {
            call.reject("Exact alarms disabled");
            return;
        }
        TodoDailyAlarmReceiver.setClockMode(getContext(), enabled);
        call.resolve();
    }

    @PluginMethod
    public void scheduleTest(PluginCall call) {
        if (!TodoDailyAlarmReceiver.exactAllowed(getContext())) {
            call.reject("Exact alarms disabled");
            return;
        }
        JSObject result = new JSObject();
        result.put("testAt", TodoDailyAlarmReceiver.scheduleTest(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void dismiss(PluginCall call) {
        Integer id = call.getInt("id");
        String time = call.getString("time");
        if (id == null || !TodoDailyAlarmReceiver.validId(id) || !TodoDailyAlarmReceiver.validTime(time)) {
            call.reject("Invalid daily todo reminder");
            return;
        }
        TodoDailyAlarmReceiver.dismiss(getContext(), id, time);
        call.resolve();
    }

    @PluginMethod
    public void update(PluginCall call) {
        Integer id = call.getInt("id");
        if (id == null || !TodoDailyAlarmReceiver.validId(id)) {
            call.reject("Invalid personal todo id");
            return;
        }
        JSONArray previousTimes = call.getArray("previousTimes");
        if (previousTimes != null) {
            for (int index = 0; index < previousTimes.length(); index++) {
                String time = previousTimes.optString(index);
                if (TodoDailyAlarmReceiver.validTime(time)) TodoDailyAlarmReceiver.cancel(getContext(), id, time);
            }
        }
        if (Boolean.TRUE.equals(call.getBoolean("previousOnce"))) {
            TodoDailyAlarmReceiver.cancelLegacyOnce(getContext(), id);
            TodoDailyAlarmReceiver.cancel(getContext(), id, TodoDailyAlarmReceiver.ONCE);
        }
        TodoDailyAlarmReceiver.ensureChannel(getContext());
        TodoDailyAlarmReceiver.armTodo(getContext(), TodoDailyAlarmReceiver.findTodo(getContext(), id));
        call.resolve();
    }
}
