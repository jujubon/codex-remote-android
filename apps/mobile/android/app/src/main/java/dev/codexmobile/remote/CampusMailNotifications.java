package dev.codexmobile.remote;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

final class CampusMailNotifications {
    static final String ORDINARY_CHANNEL = "campus_mail_silent";
    private static final String LEGACY_PRIORITY_CHANNEL = "campus_mail_priority";
    private static final String PRIORITY_CHANNEL = "campus_mail_priority_v2";
    private static final String TITLE = "收到新邮件";
    private static final int NOTIFICATION_ID = 815;
    private static final long MAX_AGE = 24 * 60 * 60 * 1000L;

    private CampusMailNotifications() {}

    static void ensureOrdinaryChannel(Context context) {
        context.getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(ORDINARY_CHANNEL, "普通邮件", NotificationManager.IMPORTANCE_LOW));
    }

    static String priorityChannel(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel legacy = manager.getNotificationChannel(LEGACY_PRIORITY_CHANNEL);
        if (legacy != null && (legacy.getImportance() == NotificationManager.IMPORTANCE_NONE
                || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && legacy.hasUserSetImportance())
                || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && legacy.hasUserSetSound()))) {
            return LEGACY_PRIORITY_CHANNEL;
        }
        NotificationChannel channel = new NotificationChannel(PRIORITY_CHANNEL, "重要邮件与待办", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("重点邮件和邮件待办到期提醒");
        manager.createNotificationChannel(channel);
        return PRIORITY_CHANNEL;
    }

    static synchronized void publish(Context context, JSONArray important, JSONArray ordinary) {
        String mode = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE)
                .getString("codex.remote.mail-notification-mode", "all");
        if ("off".equals(mode)) return;
        publish(context, important);
        if ("all".equals(mode)) publish(context, ordinary);
    }

    private static void publish(Context context, JSONArray alerts) {
        if (alerts == null || alerts.length() == 0 || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return;
        String priorityChannel = PRIORITY_CHANNEL;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ensureOrdinaryChannel(context);
            priorityChannel = priorityChannel(context);
        }

        Set<String> active = new HashSet<>();
        for (StatusBarNotification item : manager.getActiveNotifications()) {
            if (item.getId() == NOTIFICATION_ID && item.getTag() != null) active.add(item.getTag());
        }
        SharedPreferences seen = context.getSharedPreferences("campus_mail_seen_v1", Context.MODE_PRIVATE);
        SharedPreferences.Editor editor = seen.edit();
        long cutoff = System.currentTimeMillis() - MAX_AGE;
        for (String id : seen.getAll().keySet()) if (Math.abs(seen.getLong(id, 0)) < cutoff - MAX_AGE) editor.remove(id);
        for (int index = 0; index < alerts.length(); index++) {
            JSONObject alert = alerts.optJSONObject(index);
            if (alert == null) continue;
            String id = alert.optString("id");
            String mailId = alert.optString("mailId", id);
            long at = alert.optLong("at");
            if (!id.matches("[a-f0-9]{64}") || !mailId.matches("[a-f0-9]{64}") || at < cutoff) continue;
            boolean posted = seen.contains(id);
            String tag = "campus-mail-" + id;
            String silentKey = "silent." + id;
            boolean priority = alert.optBoolean("priority");
            boolean alertAgain = posted && priority && seen.contains(silentKey) && active.contains(tag);
            // A completed summary can update an existing notification, including after a reconnect.
            // A dismissed notification stays dismissed.
            String preview = alert.optString("preview", "");
            if (posted && !alertAgain && (preview.isEmpty() || !active.contains(tag) || seen.getLong(id, 0) < 0 ||
                    !priority && !seen.contains(silentKey))) continue;
            boolean sound = priority && (!posted || alertAgain);
            String channel = priority ? priorityChannel : ORDINARY_CHANNEL;
            Intent open = new Intent(context, MainActivity.class).setAction(Intent.ACTION_MAIN)
                    .setData(Uri.parse("codexremote://mail/" + mailId))
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            NotificationActionStore.decorate(open, "global", "openMail:" + mailId, "mail");
            PendingIntent pending = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification redacted = new NotificationCompat.Builder(context, channel)
                    .setSmallIcon(R.drawable.ic_codex_notification).setContentTitle(TITLE).build();
            NotificationCompat.Builder notification = new NotificationCompat.Builder(context, channel)
                    .setSmallIcon(R.drawable.ic_codex_notification).setContentTitle(alert.optString("subject", TITLE))
                    .setContentText(preview.isEmpty() ? "点击查看邮件" : preview)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(preview.isEmpty() ? "点击查看邮件" : preview))
                    .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(redacted)
                    .setContentIntent(pending).setAutoCancel(true).setOnlyAlertOnce(true).setWhen(at)
                    .setSilent(posted && !alertAgain).setPriority(priority ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_LOW);
            if (sound && Build.VERSION.SDK_INT < Build.VERSION_CODES.O) notification.setDefaults(Notification.DEFAULT_SOUND);
            try {
                if (alertAgain) manager.cancel(tag, NOTIFICATION_ID);
                manager.notify(tag, NOTIFICATION_ID, notification.build());
                editor.putLong(id, preview.isEmpty() ? at : -at);
                if (priority) editor.remove(silentKey);
                else editor.putLong(silentKey, at);
            } catch (SecurityException ignored) {
                // Permission may have been revoked since the check.
            }
        }
        editor.apply();
    }
}
