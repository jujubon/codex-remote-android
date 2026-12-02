package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import androidx.test.core.app.ApplicationProvider;
import java.util.Calendar;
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
}
