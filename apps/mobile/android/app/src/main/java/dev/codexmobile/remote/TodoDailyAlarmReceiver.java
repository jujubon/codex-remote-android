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
import java.util.Calendar;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class TodoDailyAlarmReceiver extends BroadcastReceiver {
    private static final String ALARM = "dev.codexmobile.remote.DAILY_TODO_ALARM";
    private static final String CHANNEL = "personal_todos";
    private static final String ID = "todoId";
    private static final String TIME = "time";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!ALARM.equals(intent.getAction())) {
            rearmAll(context);
            return;
        }
        int id = intent.getIntExtra(ID, 0);
        String time = intent.getStringExtra(TIME);
        JSONObject todo = findTodo(context, id);
        if (!validTime(time) || !hasTime(todo, time)) return;
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return;
        arm(context, id, time);
        if (!completedToday(todo, Calendar.getInstance(), time)) showNotification(context, id, time, todo.optString("title"));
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
        String day = String.format(Locale.ROOT, "%04d-%02d-%02d", now.get(Calendar.YEAR),
                now.get(Calendar.MONTH) + 1, now.get(Calendar.DATE));
        if (!day.equals(completion.optString("day"))) return false;
        JSONArray times = completion.optJSONArray("times");
        if (times == null) return false;
        for (int index = 0; index < times.length(); index++) {
            if (time.equals(times.optString(index))) return true;
        }
        return false;
    }

    static void rearmAll(Context context) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return;
        JSONArray todos = todos(context);
        for (int index = 0; index < todos.length(); index++) armTodo(context, todos.optJSONObject(index));
    }

    static void armTodo(Context context, JSONObject todo) {
        if (todo == null || todo.optBoolean("done")) return;
        int id = todo.optInt("id");
        JSONArray times = todo.optJSONArray("dailyTimes");
        if (!validId(id) || times == null) return;
        for (int index = 0; index < times.length(); index++) {
            String time = times.optString(index);
            if (validTime(time)) arm(context, id, time);
        }
    }

    static long nextAt(Calendar now, String time) {
        Calendar next = (Calendar) now.clone();
        next.set(Calendar.HOUR_OF_DAY, Integer.parseInt(time.substring(0, 2)));
        next.set(Calendar.MINUTE, Integer.parseInt(time.substring(3, 5)));
        next.set(Calendar.SECOND, 0);
        next.set(Calendar.MILLISECOND, 0);
        if (!next.after(now)) {
            next.add(Calendar.DATE, 1);
            next.set(Calendar.HOUR_OF_DAY, Integer.parseInt(time.substring(0, 2)));
            next.set(Calendar.MINUTE, Integer.parseInt(time.substring(3, 5)));
        }
        return next.getTimeInMillis();
    }

    private static Intent alarmIntent(Context context, int id, String time) {
        return new Intent(context, TodoDailyAlarmReceiver.class).setAction(ALARM)
                .setData(Uri.parse("rovedock-todo://alarm/" + id + "/" + time))
                .putExtra(ID, id).putExtra(TIME, time);
    }

    private static void arm(Context context, int id, String time) {
        AlarmManager manager = context.getSystemService(AlarmManager.class);
        PendingIntent intent = PendingIntent.getBroadcast(context, id, alarmIntent(context, id, time),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        long at = nextAt(Calendar.getInstance(), time);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || manager.canScheduleExactAlarms()) {
            try { manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent); return; }
            catch (SecurityException permissionChanged) { /* Use an inexact alarm if access was revoked. */ }
        }
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent);
    }

    static void cancel(Context context, int id, String time) {
        PendingIntent intent = PendingIntent.getBroadcast(context, id, alarmIntent(context, id, time),
                PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
        if (intent != null) {
            context.getSystemService(AlarmManager.class).cancel(intent);
            intent.cancel();
        }
        dismiss(context, id, time);
    }

    static void dismiss(Context context, int id, String time) {
        context.getSystemService(NotificationManager.class).cancel(time, id);
    }

    private static void showNotification(Context context, int id, String time, String title) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "待办提醒", NotificationManager.IMPORTANCE_HIGH);
            channel.enableVibration(false);
            manager.createNotificationChannel(channel);
        }
        Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse("rovedock-todo://open/" + id), context, MainActivity.class);
        PendingIntent content = PendingIntent.getActivity(context, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("待办提醒").setContentText(title)
                .setContentIntent(content).setAutoCancel(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPriority(NotificationCompat.PRIORITY_HIGH).build();
        manager.notify(time, id, notification);
    }
}
