package dev.codexmobile.remote;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.capacitorjs.plugins.localnotifications.NotificationStorage;
import com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher;
import java.util.Calendar;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class TodoDailyAlarmReceiver extends BroadcastReceiver {
    private static final String ALARM = "dev.codexmobile.remote.DAILY_TODO_ALARM";
    static final String CHANNEL = "personal_todos";
    private static final String ID = "todoId";
    private static final String TIME = "time";
    static final String ONCE = "once";
    private static final String AT = "scheduledAt";
    private static final String STATE = "todo_alarm_permissions";
    // Outside the personal todo id range. No note title, reminder time or other user data is logged.
    private static final int TEST_ID = -18422;
    private static final String TEST_TIME = "diagnostic";

    static long scheduleTest(Context context) {
        long at = System.currentTimeMillis() + 20_000;
        schedule(context, TEST_ID, TEST_TIME, at);
        context.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit()
                .putLong("testAt", at).remove("testReceived").apply();
        return at;
    }

    static long testReceived(Context context) {
        return context.getSharedPreferences(STATE, Context.MODE_PRIVATE).getLong("testReceived", 0);
    }

    static long testAt(Context context) {
        return context.getSharedPreferences(STATE, Context.MODE_PRIVATE).getLong("testAt", 0);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        // Widget updates must never block notification delivery.
        try { handleAlarm(context, intent); }
        finally { TodayWidget.refresh(context); }
    }

    private void handleAlarm(Context context, Intent intent) {
        if (!ALARM.equals(intent.getAction())) {
            rearmAll(context);
            return;
        }
        int id = intent.getIntExtra(ID, 0);
        String time = intent.getStringExtra(TIME);
        if (id == TEST_ID && TEST_TIME.equals(time)) {
            long at = intent.getLongExtra(AT, 0);
            if (at <= 0 || at != testAt(context) || testReceived(context) != 0) return;
            context.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit()
                    .putLong("testReceived", System.currentTimeMillis()).apply();
            if (NotificationManagerCompat.from(context).areNotificationsEnabled()) {
                showNotification(context, id, time, "随行台 · 这是试发的待办提醒，可以直接清除。");
            }
            return;
        }
        JSONObject todo = findTodo(context, id);
        if (!validId(id) || todo == null || todo.optBoolean("done")) return;
        long at = intent.getLongExtra(AT, 0);
        Calendar now = Calendar.getInstance();
        if (ONCE.equals(time)) {
            if (at <= 0 || at != onceAt(todo) || at > now.getTimeInMillis()) return;
        } else {
            if (!validTime(time) || !hasTime(todo, time)) return;
            // Re-read the current rule. A delivery already queued before an edit
            // must not notify on the old weekday or overwrite the new schedule.
            long next = nextAt(todo, now, time);
            if (next > 0) schedule(context, id, time, next);
            if (at > now.getTimeInMillis() || !occursOn(todo, now)
                    || (at > 0 && !localDay(now).equals(localDay(at))) || completedToday(todo, now, time)) return;
        }
        var receipt = context.getSharedPreferences(STATE, Context.MODE_PRIVATE);
        String key = "received:" + id + ":" + time;
        if (at > 0 && receipt.getLong(key, 0) == at) return;
        if (NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            showNotification(context, id, time, todo.optString("title"));
            if (at > 0) receipt.edit().putLong(key, at).putLong("lastDue", at)
                    .putLong("lastReceived", now.getTimeInMillis()).apply();
        }
    }

    static JSONArray todos(Context context) {
        String stored = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE)
                .getString("codex.remote.personal-todos", "[]");
        try { return new JSONArray(stored); }
        catch (JSONException invalid) { return new JSONArray(); }
    }

    static JSONObject findTodo(Context context, int id) {
        JSONArray todos = todos(context);
        for (int index = 0; index < todos.length(); index++) {
            JSONObject todo = todos.optJSONObject(index);
            if (todo != null && todo.optInt("id") == id) return todo;
        }
        return null;
    }

    private static boolean hasTime(JSONObject todo, String time) {
        if (todo == null || todo.optBoolean("done")) return false;
        JSONArray times = todo.optJSONArray("dailyTimes");
        if (times == null) return false;
        for (int index = 0; index < times.length(); index++) {
            if (time.equals(times.optString(index))) return true;
        }
        return false;
    }

    static boolean validTime(String time) {
        return time != null && time.matches("([01][0-9]|2[0-3]):[0-5][0-9]");
    }

    static boolean validId(int id) { return id <= -1_000_000_000 && id > -2_000_000_000; }

    static boolean completedToday(JSONObject todo, Calendar now, String time) {
        JSONObject completion = todo.optJSONObject("dailyCompletion");
        if (completion == null) return false;
        if (!localDay(now).equals(completion.optString("day"))) return false;
        JSONArray times = completion.optJSONArray("times");
        if (times == null) return false;
        for (int index = 0; index < times.length(); index++) {
            if (time.equals(times.optString(index))) return true;
        }
        return false;
    }

    private static String localDay(long at) {
        Calendar date = Calendar.getInstance();
        date.setTimeInMillis(at);
        return localDay(date);
    }

    private static String localDay(Calendar date) {
        return String.format(Locale.ROOT, "%04d-%02d-%02d", date.get(Calendar.YEAR),
                date.get(Calendar.MONTH) + 1, date.get(Calendar.DATE));
    }

    private static long onceAt(JSONObject todo) {
        JSONArray times = todo.optJSONArray("dailyTimes");
        return times == null || times.length() == 0 ? todo.optLong("remindAt") : 0;
    }

    static boolean syncPermissions(Context context) {
        var state = context.getSharedPreferences(STATE, Context.MODE_PRIVATE);
        boolean exact = exactAllowed(context);
        boolean display = NotificationManagerCompat.from(context).areNotificationsEnabled();
        if (state.contains("exact") && exact == state.getBoolean("exact", false)
                && display == state.getBoolean("display", false)) return false;
        rearmAll(context);
        return true;
    }

    static void restoreMissingOnLaunch(Context context) {
        // A PendingIntent can survive cancellation of the corresponding OS alarm.
        // Replacing the same operation is idempotent.
        rearmAll(context);
    }

    static void rearmAll(Context context) {
        JSONArray todos = todos(context);
        for (int index = 0; index < todos.length(); index++) {
            JSONObject todo = todos.optJSONObject(index);
            if (todo != null && todo.optLong("remindAt") > 0 && validId(todo.optInt("id"))) {
                cancelLegacyOnce(context, todo.optInt("id"));
            }
            armTodo(context, todo);
        }
        context.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit()
                .putBoolean("exact", exactAllowed(context))
                .putBoolean("display", NotificationManagerCompat.from(context).areNotificationsEnabled()).apply();
    }

    static void armTodo(Context context, JSONObject todo) {
        armTodo(context, todo, Calendar.getInstance());
    }

    static void armTodo(Context context, JSONObject todo, Calendar now) {
        if (todo == null || todo.optBoolean("done")) return;
        int id = todo.optInt("id");
        JSONArray times = todo.optJSONArray("dailyTimes");
        if (!validId(id)) return;
        if (times == null || times.length() == 0) {
            long at = onceAt(todo);
            if (at > now.getTimeInMillis()) {
                schedule(context, id, ONCE, at);
            }
            return;
        }
        for (int index = 0; index < times.length(); index++) {
            String time = times.optString(index);
            if (validTime(time)) {
                long next = nextAt(todo, now, time);
                if (next > 0) schedule(context, id, time, next);
            }
        }
    }

    static boolean occursOn(JSONObject todo, Calendar date) {
        JSONObject repeat = todo.optJSONObject("repeat");
        if (repeat == null) return !todo.has("repeat");
        int weekday = (date.get(Calendar.DAY_OF_WEEK) + 5) % 7 + 1;
        switch (repeat.optString("kind")) {
            case "weekdays": return weekday <= 5;
            case "weekly":
                JSONArray days = repeat.optJSONArray("weekdays");
                if (days == null) return false;
                for (int index = 0; index < Math.min(7, days.length()); index++) {
                    if (days.optInt(index) == weekday) return true;
                }
                return false;
            case "monthly":
                int day = repeat.optInt("monthDay");
                return day >= 1 && day <= 31
                        && date.get(Calendar.DATE) == Math.min(day, date.getActualMaximum(Calendar.DATE));
            default: return false;
        }
    }

    static long nextAt(Calendar now, String time) { return nextAt(new JSONObject(), now, time); }

    static long nextAt(JSONObject todo, Calendar now, String time) {
        Calendar day = (Calendar) now.clone();
        for (int offset = 0; offset <= 31; offset++, day.add(Calendar.DATE, 1)) {
            if (!occursOn(todo, day) || (offset == 0 && completedToday(todo, now, time))) continue;
            Calendar at = atOnDay(day, time);
            if (at.after(now)) return at.getTimeInMillis();
        }
        return 0;
    }

    static Calendar atOnDay(Calendar now, String time) {
        Calendar at = (Calendar) now.clone();
        at.set(Calendar.HOUR_OF_DAY, Integer.parseInt(time.substring(0, 2)));
        at.set(Calendar.MINUTE, Integer.parseInt(time.substring(3, 5)));
        at.set(Calendar.SECOND, 0);
        at.set(Calendar.MILLISECOND, 0);
        return at;
    }

    private static Intent alarmIntent(Context context, int id, String time) {
        return new Intent(context, TodoDailyAlarmReceiver.class).setAction(ALARM)
                .setData(Uri.parse("rovedock-todo://alarm/" + id + "/" + time))
                .putExtra(ID, id).putExtra(TIME, time);
    }

    static boolean exactAllowed(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S
                || context.getSystemService(AlarmManager.class).canScheduleExactAlarms();
    }

    static boolean clockMode(Context context) {
        return context.getSharedPreferences(STATE, Context.MODE_PRIVATE).getBoolean("alarmClock", false);
    }

    static void setClockMode(Context context, boolean enabled) {
        context.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit().putBoolean("alarmClock", enabled).apply();
        rearmAll(context);
    }

    static long lastDelay(Context context) {
        var prefs = context.getSharedPreferences(STATE, Context.MODE_PRIVATE);
        return prefs.contains("lastDue") ? Math.max(0, prefs.getLong("lastReceived", 0) - prefs.getLong("lastDue", 0)) : -1;
    }

    private static void schedule(Context context, int id, String time, long at) {
        AlarmManager manager = context.getSystemService(AlarmManager.class);
        PendingIntent intent = PendingIntent.getBroadcast(context, id, alarmIntent(context, id, time).putExtra(AT, at),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (exactAllowed(context)) {
            try {
                if (clockMode(context)) {
                    Intent open = id == TEST_ID ? new Intent(context, MainActivity.class)
                            : new Intent(TodayWidget.ACTION_OPEN, Uri.parse("rovedock-todo://open/" + id), context, MainActivity.class);
                    PendingIntent show = PendingIntent.getActivity(context, id, open,
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                    manager.setAlarmClock(new AlarmManager.AlarmClockInfo(at, show), intent);
                } else {
                    manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent);
                }
                return;
            }
            catch (SecurityException permissionChanged) { /* Use an inexact alarm if access was revoked. */ }
        }
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent);
    }

    static void cancelLegacyOnce(Context context, int id) {
        int flags = PendingIntent.FLAG_NO_CREATE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
        PendingIntent previous = PendingIntent.getBroadcast(context, id, new Intent(context, TimedNotificationPublisher.class), flags);
        if (previous != null) {
            context.getSystemService(AlarmManager.class).cancel(previous);
            previous.cancel();
        }
        new NotificationStorage(context).deleteNotification(Integer.toString(id));
    }

    static void cancel(Context context, int id, String time) {
        context.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit().remove("received:" + id + ":" + time).apply();
        PendingIntent intent = existingAlarm(context, id, time);
        if (intent != null) {
            context.getSystemService(AlarmManager.class).cancel(intent);
            intent.cancel();
        }
        dismiss(context, id, time);
    }

    private static PendingIntent existingAlarm(Context context, int id, String time) {
        return PendingIntent.getBroadcast(context, id, alarmIntent(context, id, time),
                PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
    }

    static void dismiss(Context context, int id, String time) {
        context.getSystemService(NotificationManager.class).cancel(time, id);
    }

    static void ensureChannel(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "待办提醒", NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("单次、每天、工作日、每周和每月待办提醒");
            channel.enableVibration(false);
            manager.createNotificationChannel(channel);
        }
    }

    private static void showNotification(Context context, int id, String time, String title) {
        ensureChannel(context);
        Intent open = id == TEST_ID ? new Intent(context, MainActivity.class)
                : new Intent(TodayWidget.ACTION_OPEN, Uri.parse("rovedock-todo://open/" + id), context, MainActivity.class);
        PendingIntent content = PendingIntent.getActivity(context, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification redacted = new NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_codex_notification).setContentTitle("待办提醒").build();
        Notification notification = new NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_codex_notification).setContentTitle("待办提醒").setContentText(title)
                .setCategory(NotificationCompat.CATEGORY_REMINDER).setPublicVersion(redacted)
                .setContentIntent(content).setAutoCancel(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPriority(NotificationCompat.PRIORITY_HIGH).build();
        try {
            context.getSystemService(NotificationManager.class).notify(time, id, notification);
        } catch (SecurityException ignored) { /* Permission can change after the initial check. */ }
    }
}
