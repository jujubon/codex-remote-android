package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;

import android.app.NotificationManager;
import android.content.Context;
import android.service.notification.StatusBarNotification;
import androidx.test.core.app.ApplicationProvider;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class CampusMailNotificationsTest {
    private final Context context = ApplicationProvider.getApplicationContext();
    private final NotificationManager manager = context.getSystemService(NotificationManager.class);

    @Test
    public void replayUpgradesAnActiveSilentNoticeAndPreservesItsMailLink() throws Exception {
        String id = "a".repeat(64);
        JSONArray ordinary = alerts(id, false);
        CampusMailNotifications.publish(context, null, ordinary);
        StatusBarNotification[] posted = manager.getActiveNotifications();
        assertEquals(1, posted.length);
        assertEquals("campus_mail_silent", posted[0].getNotification().getChannelId());
        JSONArray important = alerts(id, true);
        CampusMailNotifications.publish(context, important, null);
        CampusMailNotifications.publish(context, important, ordinary);
        posted = manager.getActiveNotifications();
        assertEquals(1, posted.length);
        assertEquals("campus_mail_priority_v2", posted[0].getNotification().getChannelId());
        assertEquals(NotificationManager.IMPORTANCE_HIGH,
                manager.getNotificationChannel("campus_mail_priority_v2").getImportance());
        assertEquals("codexremote://mail/" + id,
                org.robolectric.Shadows.shadowOf(posted[0].getNotification().contentIntent).getSavedIntent().getDataString());
    }

    @Test
    public void keepsAUserBlockedLegacyChannelBlocked() throws Exception {
        manager.createNotificationChannel(new android.app.NotificationChannel("campus_mail_priority", "旧邮件渠道",
                NotificationManager.IMPORTANCE_NONE));
        assertEquals("campus_mail_priority", CampusMailNotifications.priorityChannel(context));
    }

    @Test
    public void devicePreferenceFiltersRoutineAndPriorityAlerts() throws Exception {
        context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).edit()
                .putString("codex.remote.mail-notification-mode", "important").apply();
        CampusMailNotifications.publish(context, alerts("b".repeat(64), true), alerts("c".repeat(64), false));
        assertEquals(1, manager.getActiveNotifications().length);
        manager.cancelAll();
        context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).edit()
                .putString("codex.remote.mail-notification-mode", "off").apply();
        CampusMailNotifications.publish(context, alerts("d".repeat(64), true), alerts("e".repeat(64), false));
        assertEquals(0, manager.getActiveNotifications().length);
    }

    private JSONArray alerts(String id, boolean priority) throws Exception {
        return new JSONArray().put(new JSONObject().put("id", id).put("priority", priority)
                .put("at", System.currentTimeMillis()).put("subject", "示例邮件"));
    }
}
