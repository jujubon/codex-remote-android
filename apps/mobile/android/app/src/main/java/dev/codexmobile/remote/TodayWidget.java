package dev.codexmobile.remote;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Locale;

public final class TodayWidget extends AppWidgetProvider {
    static final String STORE = "today_widget";

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        update(context, manager, ids);
    }

    @Override public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        String action = intent.getAction();
        if (Intent.ACTION_DATE_CHANGED.equals(action) || Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            refresh(context);
        }
    }

    static void refresh(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager != null) update(context, manager, manager.getAppWidgetIds(new ComponentName(context, TodayWidget.class)));
    }

    private static void update(Context context, AppWidgetManager manager, int[] ids) {
        if (ids.length == 0) return;
        Calendar now = Calendar.getInstance();
        var format = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT);
        String today = format.format(now.getTime());
        var prefs = context.getSharedPreferences(STORE, Context.MODE_PRIVATE);
        String base = prefs.getString("day", "");
        String training = "打开健身";
        if (!base.isEmpty()) {
            if (prefs.getBoolean("active", false)) training = "继续训练";
            else if (today.equals(base)) training = prefs.getString("today", training);
            else if (today.equals(prefs.getString("nextDay", ""))) training = prefs.getString("next", training);
            else if (today.compareTo(base) > 0) training = prefs.getString("later", training);
        }
        Todo next = nextTodo(context, now);
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.today_widget);
        view.setTextViewText(R.id.widget_todo_label, next == null ? "暂无定时待办" : next.title);
        view.setTextViewText(R.id.widget_todo_time, next == null ? "待办" : next.label);
        view.setTextViewText(R.id.widget_training_label, training);
        view.setOnClickPendingIntent(R.id.widget_todo, open(context, 214001,
                next == null ? "rovedock-widget://todos" : "rovedock-todo://open/" + next.id));
        view.setOnClickPendingIntent(R.id.widget_training, open(context, 214002, "rovedock-widget://training"));
        manager.updateAppWidget(ids, view);
    }

    private static PendingIntent open(Context context, int id, String uri) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uri), context, MainActivity.class);
        return PendingIntent.getActivity(context, id, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static final class Todo {
        final int id;
        final long time;
        final String title;
        final String label;
        Todo(int id, long time, String title, String label) {
            this.id = id; this.time = time; this.title = title; this.label = label;
        }
    }

    private static Todo nextTodo(Context context, Calendar now) {
        var todos = TodoDailyAlarmReceiver.todos(context);
        Todo next = null;
        long clock = now.getTimeInMillis();
        for (int i = 0; i < todos.length(); i++) {
            var todo = todos.optJSONObject(i);
            if (todo == null || todo.optBoolean("done") || !TodoDailyAlarmReceiver.validId(todo.optInt("id"))) continue;
            int id = todo.optInt("id");
            String title = todo.optString("title", "个人待办");
            var times = todo.optJSONArray("dailyTimes");
            if (times == null || times.length() == 0) {
                long at = todo.optLong("remindAt");
                if (at > 0 && (next == null || at < next.time)) {
                    next = new Todo(id, at, title, at <= clock ? "已到点" : new SimpleDateFormat("M/d HH:mm", Locale.ROOT).format(at));
                }
            } else {
                for (int j = 0; j < times.length(); j++) {
                    String time = times.optString(j);
                    if (!TodoDailyAlarmReceiver.validTime(time)) continue;
                    long todayAt = TodoDailyAlarmReceiver.atOnDay(now, time).getTimeInMillis();
                    boolean completed = TodoDailyAlarmReceiver.completedToday(todo, now, time);
                    if (completed) continue;
                    String label = todayAt <= clock ? "已到点 · " + time : time;
                    if (next == null || todayAt < next.time) next = new Todo(id, todayAt, title, label);
                }
            }
        }
        return next;
    }
}
