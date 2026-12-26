package dev.codexmobile.remote;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public final class TodayWidget extends AppWidgetProvider {
    static final String STORE = "today_widget";
    static final String ACTION_OPEN = "dev.codexmobile.remote.OPEN_TODAY";
    static final String TODOS_URI = "rovedock-widget://todos";
    static final String TRAINING_URI = "rovedock-widget://training";

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        update(context, manager, ids);
    }

    @Override public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        update(context, manager, new int[] { id });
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
        String trainingDetail = "查看训练安排";
        if (!base.isEmpty()) {
            boolean active = prefs.getBoolean("active", false);
            if (active) training = prefs.getString("activeTitle", "继续训练");
            else if (today.equals(base)) training = prefs.getString("today", training);
            else if (today.equals(prefs.getString("nextDay", ""))) training = prefs.getString("next", training);
            else if (today.compareTo(base) > 0) training = prefs.getString("later", training);
            String detail = prefs.getString("trainingDetail", "");
            if ((active || today.equals(base)) && !detail.isEmpty()) trainingDetail = detail;
            else if ("今天休息".equals(training)) trainingDetail = "查看最近训练记录";
        }
        List<Todo> todos = pendingTodos(context, now);
        for (int id : ids) {
            RemoteViews compact = views(context, id, false, todos, training, trainingDetail);
            if (todos.size() < 2) { manager.updateAppWidget(id, compact); continue; }
            RemoteViews expanded = views(context, id, true, todos, training, trainingDetail);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                manager.updateAppWidget(id, new RemoteViews(Map.of(new SizeF(132, 110), compact, new SizeF(132, 165), expanded)));
            } else {
                Bundle options = manager.getAppWidgetOptions(id);
                boolean landscapeFits = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT) >= 165;
                boolean portraitFits = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT) >= 165;
                manager.updateAppWidget(id, new RemoteViews(landscapeFits ? expanded : compact, portraitFits ? expanded : compact));
            }
        }
    }

    static RemoteViews views(Context context, int widgetId, boolean expanded, List<Todo> todos, String training, String trainingDetail) {
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.today_widget);
        Todo first = todos.isEmpty() ? null : todos.get(0);
        boolean showSecond = expanded && todos.size() > 1;
        String todoDetail = first == null ? "查看个人待办" : first.label;
        int remaining = todos.size() - (showSecond ? 2 : 1);
        if (remaining > 0) todoDetail += " · 另有 " + remaining + " 项";
        bind(context, view, widgetId, R.id.widget_todo, R.id.widget_todo_label, R.id.widget_todo_time,
                first == null ? "暂无定时待办" : first.title, todoDetail, first == null ? TODOS_URI : first.uri());
        view.setViewVisibility(R.id.widget_todo_second, showSecond ? View.VISIBLE : View.GONE);
        if (showSecond) {
            Todo second = todos.get(1);
            bind(context, view, widgetId, R.id.widget_todo_second, R.id.widget_todo_second_label, R.id.widget_todo_second_time,
                    second.title, second.label, second.uri());
        }
        bind(context, view, widgetId, R.id.widget_training, R.id.widget_training_label, R.id.widget_training_detail,
                training, trainingDetail, TRAINING_URI);
        return view;
    }

    private static void bind(Context context, RemoteViews view, int widgetId, int row, int label, int detail,
                             String titleText, String detailText, String uri) {
        view.setTextViewText(label, titleText);
        view.setTextViewText(detail, detailText);
        view.setContentDescription(row, titleText + " · " + detailText);
        view.setOnClickPendingIntent(row, open(context, widgetId, uri));
    }

    static PendingIntent open(Context context, int widgetId, String uri) {
        Intent intent = new Intent(ACTION_OPEN, Uri.parse(uri), context, MainActivity.class);
        return PendingIntent.getActivity(context, widgetId, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    static final class Todo {
        final int id;
        final long time;
        final String title;
        final String label;
        Todo(int id, long time, String title, String label) {
            this.id = id; this.time = time; this.title = title; this.label = label;
        }
        String uri() { return "rovedock-todo://open/" + id; }
    }

    static List<Todo> pendingTodos(Context context, Calendar now) {
        var todos = TodoDailyAlarmReceiver.todos(context);
        List<Todo> pending = new ArrayList<>();
        var timeLabel = new SimpleDateFormat("HH:mm", Locale.ROOT);
        var futureLabel = new SimpleDateFormat("M/d HH:mm", Locale.ROOT);
        timeLabel.setTimeZone(now.getTimeZone());
        futureLabel.setTimeZone(now.getTimeZone());
        long clock = now.getTimeInMillis();
        for (int i = 0; i < todos.length(); i++) {
            var todo = todos.optJSONObject(i);
            if (todo == null || todo.optBoolean("done") || !TodoDailyAlarmReceiver.validId(todo.optInt("id"))) continue;
            int id = todo.optInt("id");
            String title = todo.optString("title", "个人待办");
            var times = todo.optJSONArray("dailyTimes");
            if (times == null || times.length() == 0) {
                long at = todo.optLong("remindAt");
                if (at > 0) {
                    Calendar due = (Calendar) now.clone();
                    due.setTimeInMillis(at);
                    boolean today = due.get(Calendar.YEAR) == now.get(Calendar.YEAR) && due.get(Calendar.DAY_OF_YEAR) == now.get(Calendar.DAY_OF_YEAR);
                    String label = (today ? timeLabel : futureLabel).format(due.getTime());
                    pending.add(new Todo(id, at, title, at <= clock ? "已到点 · " + label : label));
                }
            } else {
                if (!TodoDailyAlarmReceiver.occursOn(todo, now)) continue;
                for (int j = 0; j < times.length(); j++) {
                    String time = times.optString(j);
                    if (!TodoDailyAlarmReceiver.validTime(time)) continue;
                    long todayAt = TodoDailyAlarmReceiver.atOnDay(now, time).getTimeInMillis();
                    boolean completed = TodoDailyAlarmReceiver.completedToday(todo, now, time);
                    if (completed) continue;
                    String label = todayAt <= clock ? "已到点 · " + time : time;
                    pending.add(new Todo(id, todayAt, title, label));
                }
            }
        }
        pending.sort(Comparator.comparingLong(todo -> todo.time));
        return pending;
    }
}
