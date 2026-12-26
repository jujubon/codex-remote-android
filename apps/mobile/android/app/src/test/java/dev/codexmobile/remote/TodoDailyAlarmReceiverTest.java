package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import androidx.test.core.app.ApplicationProvider;
import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class TodoDailyAlarmReceiverTest {
    @Test
    public void recurringRulesPreserveIndividualTimesAndClampShortMonths() throws Exception {
        Calendar now = Calendar.getInstance(TimeZone.getTimeZone("Asia/Shanghai"));
        now.clear();
        now.set(2028, Calendar.FEBRUARY, 25, 10, 0); // Friday
        var task = new org.json.JSONObject("{\"repeat\":{\"kind\":\"weekdays\"},"
                + "\"dailyCompletion\":{\"day\":\"2028-02-25\",\"times\":[\"12:00\"]}}");
        Calendar expected = (Calendar) now.clone();
        expected.set(2028, Calendar.FEBRUARY, 28, 12, 0);
        assertEquals(expected.getTimeInMillis(), TodoDailyAlarmReceiver.nextAt(task, now, "12:00"));
        assertEquals(TodoDailyAlarmReceiver.nextAt(now, "18:00"), TodoDailyAlarmReceiver.nextAt(task, now, "18:00"));
        task = new org.json.JSONObject("{\"repeat\":{\"kind\":\"weekly\",\"weekdays\":[1,7]}}");
        expected.set(2028, Calendar.FEBRUARY, 27, 12, 0);
        assertEquals(expected.getTimeInMillis(), TodoDailyAlarmReceiver.nextAt(task, now, "12:00"));
        task = new org.json.JSONObject("{\"repeat\":{\"kind\":\"monthly\",\"monthDay\":31}}");
        expected.set(2028, Calendar.FEBRUARY, 29, 12, 0);
        assertEquals(expected.getTimeInMillis(), TodoDailyAlarmReceiver.nextAt(task, now, "12:00"));
        now.setTimeInMillis(expected.getTimeInMillis());
        expected.set(2028, Calendar.MARCH, 31, 12, 0);
        assertEquals(expected.getTimeInMillis(), TodoDailyAlarmReceiver.nextAt(task, now, "12:00"));
    }

    @Test
    public void alarmClockSurvivesLostScheduleAndDoesNotAlertAgainAfterDelivery() {
        Context context = ApplicationProvider.getApplicationContext();
        var alarms = context.getSystemService(AlarmManager.class);
        var prefs = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        int id = -1000000066;
        long at = System.currentTimeMillis() + 60000;
        prefs.edit().putString("codex.remote.personal-todos", "[{\"id\":" + id + ",\"remindAt\":" + at + "}]").apply();
        TodoDailyAlarmReceiver.setClockMode(context, true);
        assertEquals(at, alarms.getNextAlarmClock().getTriggerTime());
        var scheduled = Shadows.shadowOf(alarms).getNextScheduledAlarm();
        alarms.cancel(scheduled.operation);
        TodoDailyAlarmReceiver.restoreMissingOnLaunch(context);
        assertEquals(at, alarms.getNextAlarmClock().getTriggerTime());
        var notices = context.getSystemService(NotificationManager.class);
        long due = System.currentTimeMillis() - 100;
        prefs.edit().putString("codex.remote.personal-todos", "[{\"id\":" + id + ",\"remindAt\":" + due + "}]").apply();
        var event = new Intent("dev.codexmobile.remote.DAILY_TODO_ALARM").putExtra("todoId", id)
                .putExtra("time", "once").putExtra("scheduledAt", due);
        new TodoDailyAlarmReceiver().onReceive(context, event);
        assertEquals(1, notices.getActiveNotifications().length);
        notices.cancelAll();
        new TodoDailyAlarmReceiver().onReceive(context, event);
        assertEquals(0, notices.getActiveNotifications().length);
    }

    @Test
    public void completingEarlyMovesOnlyThatAlarmToTomorrowAndUndoRestoresToday() {
        Context context = ApplicationProvider.getApplicationContext();
        var prefs = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        Calendar now = Calendar.getInstance();
        now.set(2026, Calendar.DECEMBER, 14, 10, 0, 0);
        TodoDailyAlarmReceiver.setClockMode(context, true);
        String todo = "[{\"id\":-1000000011,\"dailyTimes\":[\"12:05\",\"18:05\"]";
        prefs.edit().putString("codex.remote.personal-todos", todo +
                ",\"dailyCompletion\":{\"day\":\"2026-12-14\",\"times\":[\"12:05\"]}}]").apply();
        var alarms = context.getSystemService(AlarmManager.class);
        TodoDailyAlarmReceiver.armTodo(context, TodoDailyAlarmReceiver.findTodo(context, -1000000011), now);
        Calendar tomorrow = (Calendar) now.clone();
        tomorrow.add(Calendar.DATE, 1);
        assertEquals(java.util.Arrays.asList(TodoDailyAlarmReceiver.nextAt(now, "18:05"),
                TodoDailyAlarmReceiver.nextAt(tomorrow, "12:05")), scheduledTimes(alarms));
        prefs.edit().putString("codex.remote.personal-todos", todo + "}]").apply();
        TodoDailyAlarmReceiver.armTodo(context, TodoDailyAlarmReceiver.findTodo(context, -1000000011), now);
        assertEquals(java.util.Arrays.asList(TodoDailyAlarmReceiver.nextAt(now, "12:05"),
                TodoDailyAlarmReceiver.nextAt(now, "18:05")), scheduledTimes(alarms));
    }

    private static java.util.List<Long> scheduledTimes(AlarmManager alarms) {
        return Shadows.shadowOf(alarms).getScheduledAlarms().stream().map(a -> a.triggerAtTime)
                .sorted().collect(java.util.stream.Collectors.toList());
    }

    @Test
    public void testReminderUsesRealAlarmReceiverWithoutModifyingTodos() {
        Context context = ApplicationProvider.getApplicationContext();
        var manager = context.getSystemService(AlarmManager.class);
        long at = TodoDailyAlarmReceiver.scheduleTest(context);
        assertEquals(at, TodoDailyAlarmReceiver.testAt(context));
        assertEquals(0, TodoDailyAlarmReceiver.testReceived(context));
        var alarm = Shadows.shadowOf(manager).getNextScheduledAlarm();
        Intent event = Shadows.shadowOf(alarm.operation).getSavedIntent();
        var receiver = new TodoDailyAlarmReceiver();
        receiver.onReceive(context, new Intent(event).putExtra("scheduledAt", at - 1));
        assertEquals(0, TodoDailyAlarmReceiver.testReceived(context));
        receiver.onReceive(context, event);
        assertEquals(true, TodoDailyAlarmReceiver.testReceived(context) > 0);
        assertEquals(1, context.getSystemService(NotificationManager.class).getActiveNotifications().length);
        assertEquals(0, TodoDailyAlarmReceiver.todos(context).length());
    }

    @Test
    public void nextAlarmUsesTheSelectedClockTimeAcrossDaysAndDaylightSaving() {
        Calendar now = Calendar.getInstance(TimeZone.getTimeZone("America/New_York"));
        now.clear();
        now.set(2026, Calendar.MARCH, 7, 12, 0);
        Calendar next = (Calendar) now.clone();
        next.setTimeInMillis(TodoDailyAlarmReceiver.nextAt(now, "18:30"));
        assertEquals(7, next.get(Calendar.DATE));
        assertEquals(18, next.get(Calendar.HOUR_OF_DAY));
        assertEquals(30, next.get(Calendar.MINUTE));
        next.setTimeInMillis(TodoDailyAlarmReceiver.nextAt(now, "09:30"));
        assertEquals(8, next.get(Calendar.DATE));
        assertEquals(9, next.get(Calendar.HOUR_OF_DAY));
        assertEquals(30, next.get(Calendar.MINUTE));
    }

    @Test
    public void restoresTwoTimesInOneTodoAndIgnoresADeletedOccurrence() {
        Context context = ApplicationProvider.getApplicationContext();
        var prefs = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        String key = "codex.remote.personal-todos";
        int id = -1000000001;
        prefs.edit().putString(key, "[{\"id\":" + id + ",\"title\":\"test\",\"dailyTimes\":[\"12:30\",\"18:30\"]}]").apply();
        var manager = context.getSystemService(AlarmManager.class);
        var notices = context.getSystemService(NotificationManager.class);
        TodoDailyAlarmReceiver.rearmAll(context);
        assertEquals(2, Shadows.shadowOf(manager).getScheduledAlarms().size());

        Intent event = new Intent("dev.codexmobile.remote.DAILY_TODO_ALARM").putExtra("todoId", id).putExtra("time", "12:30");
        new TodoDailyAlarmReceiver().onReceive(context, event);
        assertEquals(2, Shadows.shadowOf(manager).getScheduledAlarms().size());
        var notification = notices.getActiveNotifications()[0].getNotification();
        assertEquals("rovedock-todo://open/" + id, Shadows.shadowOf(notification.contentIntent).getSavedIntent().getDataString());

        prefs.edit().remove(key).apply();
        TodoDailyAlarmReceiver.cancel(context, id, "12:30");
        TodoDailyAlarmReceiver.cancel(context, id, "18:30");
        new TodoDailyAlarmReceiver().onReceive(context, event);
        assertEquals(0, Shadows.shadowOf(manager).getScheduledAlarms().size());
        assertEquals(0, notices.getActiveNotifications().length);
    }

    @Test
    public void suppressesOnlyTheCompletedTimeAndKeepsTomorrowArmed() {
        Context context = ApplicationProvider.getApplicationContext();
        var prefs = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        Calendar now = Calendar.getInstance();
        String day = String.format(Locale.ROOT, "%04d-%02d-%02d", now.get(Calendar.YEAR),
                now.get(Calendar.MONTH) + 1, now.get(Calendar.DATE));
        int id = -1000000002;
        prefs.edit().putString("codex.remote.personal-todos", "[{\"id\":" + id
                + ",\"title\":\"test\",\"dailyTimes\":[\"12:30\",\"18:30\"],\"dailyCompletion\":{\"day\":\""
                + day + "\",\"times\":[\"12:30\"]}}]").apply();
        var alarms = context.getSystemService(AlarmManager.class);
        var notices = context.getSystemService(NotificationManager.class);
        TodoDailyAlarmReceiver.rearmAll(context);
        var receiver = new TodoDailyAlarmReceiver();
        var event = new Intent("dev.codexmobile.remote.DAILY_TODO_ALARM").putExtra("todoId", id);
        receiver.onReceive(context, event.putExtra("time", "12:30"));
        assertEquals(0, notices.getActiveNotifications().length);
        assertEquals(2, Shadows.shadowOf(alarms).getScheduledAlarms().size());
        receiver.onReceive(context, event.putExtra("time", "18:30"));
        assertEquals(1, notices.getActiveNotifications().length);
        now.add(Calendar.DATE, 1);
        assertEquals(false, TodoDailyAlarmReceiver.completedToday(TodoDailyAlarmReceiver.findTodo(context, id), now, "12:30"));
    }

    @Test
    public void restoresOneTimeReminderAndPostsWithoutOpeningAnActivity() throws Exception {
        Context context = ApplicationProvider.getApplicationContext();
        var prefs = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        int id = -1000000003;
        long at = System.currentTimeMillis() + 60_000;
        prefs.edit().putString("codex.remote.personal-todos", "[{\"id\":" + id
                + ",\"title\":\"示例待办\",\"remindAt\":" + at + "}]").apply();
        var alarms = context.getSystemService(AlarmManager.class);
        var notices = context.getSystemService(NotificationManager.class);
        new TodoDailyAlarmReceiver().onReceive(context, new Intent(Intent.ACTION_BOOT_COMPLETED));
        var scheduled = Shadows.shadowOf(alarms).getNextScheduledAlarm();
        assertEquals(AlarmManager.RTC_WAKEUP, scheduled.type);
        assertEquals(at, scheduled.triggerAtTime);
        long due = System.currentTimeMillis() - 1000;
        prefs.edit().putString("codex.remote.personal-todos", "[{\"id\":" + id
                + ",\"title\":\"示例待办\",\"remindAt\":" + due + "}]").apply();
        new TodoDailyAlarmReceiver().onReceive(context, Shadows.shadowOf(scheduled.operation).getSavedIntent());
        assertEquals(0, notices.getActiveNotifications().length);
        Intent valid = new Intent("dev.codexmobile.remote.DAILY_TODO_ALARM").putExtra("todoId", id)
                .putExtra("time", "once").putExtra("scheduledAt", due);
        new TodoDailyAlarmReceiver().onReceive(context, valid);
        var notice = notices.getActiveNotifications()[0].getNotification();
        assertEquals("personal_todos", notice.getChannelId());
        assertEquals(NotificationManager.IMPORTANCE_HIGH, notices.getNotificationChannel(notice.getChannelId()).getImportance());
        assertEquals("rovedock-todo://open/" + id, Shadows.shadowOf(notice.contentIntent).getSavedIntent().getDataString());
    }
}
