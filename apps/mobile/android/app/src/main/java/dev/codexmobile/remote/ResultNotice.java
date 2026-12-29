package dev.codexmobile.remote;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

// Presentation only. Completion claims and the journal still belong to each
// individual turn, even when a foreground event races a background replay.
final class ResultNotice {
    private ResultNotice() {}

    static String tag(String threadId, boolean completed, String channel) {
        if (!completed || !CodexNotificationChannels.TASK_RESULTS.equals(channel) ||
                threadId == null || threadId.isEmpty()) return null;
        return "rovedock-completed-" + threadId;
    }

    static void show(NotificationManagerCompat manager, NotificationCompat.Builder builder, int eventId, String tag) {
        if (tag == null) manager.notify(eventId, builder.build());
        else manager.notify(tag, 1, builder.setOnlyAlertOnce(true).build());
    }
}
