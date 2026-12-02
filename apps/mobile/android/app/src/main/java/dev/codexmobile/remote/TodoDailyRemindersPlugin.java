package dev.codexmobile.remote;

import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;

@CapacitorPlugin(name = "TodoDailyReminders")
public final class TodoDailyRemindersPlugin extends Plugin {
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
        if (NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) {
            TodoDailyAlarmReceiver.armTodo(getContext(), TodoDailyAlarmReceiver.findTodo(getContext(), id));
        }
        call.resolve();
    }
}
