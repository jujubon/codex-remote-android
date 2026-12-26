package dev.codexmobile.remote;

import android.content.Context;
import androidx.test.core.app.ApplicationProvider;
import com.getcapacitor.JSObject;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class ThreadNotificationCenterTest {
    private static final String SCOPE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    private Context context;

    @Before public void reset() {
        context = ApplicationProvider.getApplicationContext();
        ThreadNotificationCenter.clear(context);
    }

    private JSObject apply(String action, long at, JSONObject command) throws Exception {
        return ThreadNotificationCenter.apply(context, command.put("scope", SCOPE).put("action", action), at);
    }

    private JSObject event(String kind, int id, long at) throws Exception {
        return apply("record", at, new JSONObject().put("threadId", "thread")
                .put("kind", kind).put("id", id).put("body", "not-recorded"));
    }

    @Test public void deduplicatesBetweenBridgeAndServiceAndReadOnlyChangesHistory() throws Exception {
        long now = System.currentTimeMillis();
        assertTrue(ThreadNotificationCenter.record(context, SCOPE, "thread", 5, "input"));
        JSObject result = event("input", 5, now + 100);
        assertEquals(1, result.getJSONArray("events").length());
        apply("read", now + 200, new JSONObject().put("through", now + 100).put("threadId", "thread"));
        result = event("input", 5, now + 300);
        assertTrue(result.getJSONArray("events").getJSONObject(0).getBoolean("read"));
        assertFalse(result.toString().contains("not-recorded"));
        assertFalse(ThreadNotificationCenter.preferences(context).getString(SCOPE, "").contains("not-recorded"));
        assertTrue(ThreadNotificationCenter.clear(context));
        assertEquals(0, apply("snapshot", now + 400, new JSONObject()).getJSONArray("events").length());
    }

    @Test public void backgroundMuteAndReadLeaveApprovalPendingWithoutPostingAnOsAlert() throws Exception {
        long now = System.currentTimeMillis();
        apply("set", now, new JSONObject().put("threadId", "thread").put("mode", "mute"));
        CodexNotificationLedger ledger = new CodexNotificationLedger(context);
        ledger.setFingerprint(SCOPE);
        CodexBackgroundSocket socket = new CodexBackgroundSocket(context);
        try {
            var approval = CodexBackgroundSocket.class.getDeclaredMethod("handleApproval", JSONObject.class);
            approval.setAccessible(true);
            approval.invoke(socket, new JSONObject().put("threadId", "thread").put("requestId", "pending")
                    .put("method", "item/tool/requestUserInput").put("command", "private-example"));
            assertEquals(0, context.getSystemService(android.app.NotificationManager.class).getActiveNotifications().length);
            JSObject result = apply("read", now + 200, new JSONObject().put("through", Long.MAX_VALUE));
            assertEquals(1, result.getJSONArray("events").length());
            JSONObject entry = result.getJSONArray("events").getJSONObject(0);
            assertTrue(entry.getBoolean("read"));
            assertEquals("input", entry.getString("kind"));
            assertFalse(result.toString().contains("private-example"));
            assertEquals("thread", ledger.approvals().get("pending"));
        } finally {
            socket.stop();
            ledger.clear();
        }
    }

    @Test public void expirationSilentReplayAndOtherBindingsAreIndependent() throws Exception {
        apply("set", 0, new JSONObject().put("threadId", "thread").put("mode", "mute"));
        assertFalse(event("failed", 1, 500).getBoolean("notify"));
        assertFalse(event("failed", 1, 3_600_001).getBoolean("notify"));
        assertTrue(event("completed", 2, 3_600_002).getBoolean("notify"));
        JSObject other = ThreadNotificationCenter.apply(context, new JSONObject().put("action", "snapshot")
            .put("scope", "B" + SCOPE.substring(1)), 5000);
        assertEquals(0, other.getJSONArray("events").length());
        assertEquals(0, apply("snapshot", 15L * 86_400_000, new JSONObject()).getJSONArray("events").length());
    }

    @Test public void pendingAndCurrentTurnModesUseTheSameIdAsForeground() throws Exception {
        apply("set", 0, new JSONObject().put("threadId", "thread").put("mode", "pending"));
        assertTrue(event("approval", 3, 100).getBoolean("notify"));
        assertTrue(event("queue", 4, 200).getBoolean("notify"));
        assertFalse(event("completed", 5, 300).getBoolean("notify"));
        int target = CodexBackgroundSocket.notificationId("turn:fixture:one");
        assertEquals(595066360, target);
        apply("set", 400, new JSONObject().put("threadId", "thread").put("mode", "turn").put("target", target));
        assertFalse(event("completed", 6, 500).getBoolean("notify"));
        assertFalse(event("input", 7, 600).getBoolean("notify"));
        JSObject result = event("quota", target, 700);
        assertTrue(result.getBoolean("notify"));
        assertEquals(0, result.getJSONArray("preferences").length());
        assertTrue(event("approval", 8, 800).getBoolean("notify"));
    }
}
