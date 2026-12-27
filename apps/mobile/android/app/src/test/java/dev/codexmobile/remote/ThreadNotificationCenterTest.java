package dev.codexmobile.remote;

import android.content.Context;
import androidx.test.core.app.ApplicationProvider;
import com.getcapacitor.JSObject;
import org.json.JSONArray;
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

    @Test public void marksOnlySelectedEventsEvenWithReusedIdsAndNewNotifications() throws Exception {
        long now = System.currentTimeMillis();
        JSONObject chosen = event("input", 5, now).getJSONArray("events").getJSONObject(0);
        event("approval", 5, now);
        apply("record", now, new JSONObject().put("threadId", "second").put("kind", "input").put("id", 5));
        long later = now + 7 * 60_000L;
        event("input", 5, later);
        JSONArray events = apply("read", later, new JSONObject().put("through", later)
                .put("selected", new JSONArray().put(chosen))).getJSONArray("events");
        assertEquals(4, events.length());
        for (int i = 0; i < events.length(); ++i) {
            JSONObject e = events.getJSONObject(i);
            boolean match = e.getLong("at") == now && e.getString("kind").equals("input")
                    && e.getString("threadId").equals("thread");
            assertEquals(match, e.getBoolean("read"));
        }
    }

    @Test public void emptySelectionDoesNotBecomeReadAll() throws Exception {
        long now = System.currentTimeMillis();
        event("input", 1, now);
        JSONObject result = apply("read", now, new JSONObject().put("through", now).put("selected", new JSONArray()));
        assertFalse(result.getJSONArray("events").getJSONObject(0).getBoolean("read"));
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

    @Test public void delayedThreadOpenReadsThroughTapOnlyAndKeepsPendingHistoryAndSettings() throws Exception {
        long tap = 1_800_000_000_000L;
        String otherScope = "B" + SCOPE.substring(1);
        apply("set", tap - 5, new JSONObject().put("threadId", "thread").put("mode", "pending"));
        event("completed", 10, tap - 4);
        apply("record", tap - 3, new JSONObject().put("threadId", "other")
                .put("kind", "input").put("id", 11));
        ThreadNotificationCenter.apply(context, new JSONObject().put("scope", otherScope)
                .put("action", "record").put("threadId", "thread").put("kind", "input").put("id", 11), tap);
        event("input", 11, tap);

        // A newer request can arrive while the WebView starts or before a duplicate tap is consumed.
        event("queue", 12, tap + 1);
        JSONObject read = new JSONObject().put("threadId", "thread").put("through", tap);
        apply("read", tap + 100, read);
        event("approval", 13, tap + 101);
        apply("read", tap + 200, read);

        JSObject saved = apply("snapshot", tap + 201, new JSONObject());
        var events = saved.getJSONArray("events");
        assertEquals(5, events.length());
        for (int i = 0; i < events.length(); i++) {
            JSONObject entry = events.getJSONObject(i);
            boolean expected = "thread".equals(entry.getString("threadId")) && entry.getLong("at") <= tap;
            assertEquals(expected, entry.getBoolean("read"));
        }
        assertEquals("approval", events.getJSONObject(0).getString("kind"));
        assertEquals("queue", events.getJSONObject(1).getString("kind"));
        JSONObject input = events.getJSONObject(2);
        assertEquals("input", input.getString("kind"));
        assertEquals(11, input.getInt("id"));
        assertEquals(tap, input.getLong("at"));
        assertTrue(input.getBoolean("read"));
        assertFalse(input.getBoolean("silent"));
        assertEquals("other", events.getJSONObject(3).getString("threadId"));
        assertTrue(events.getJSONObject(4).getBoolean("silent"));
        assertEquals(1, saved.getJSONArray("preferences").length());
        assertEquals("pending", saved.getJSONArray("preferences").getJSONObject(0).getString("mode"));
        assertFalse(event("completed", 14, tap + 202).getBoolean("notify"));
        assertTrue(event("input", 15, tap + 203).getBoolean("notify"));

        JSObject other = ThreadNotificationCenter.apply(context, new JSONObject()
                .put("scope", otherScope).put("action", "snapshot"), tap + 204);
        assertEquals(1, other.getJSONArray("events").length());
        assertFalse(other.getJSONArray("events").getJSONObject(0).getBoolean("read"));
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
