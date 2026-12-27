package dev.codexmobile.remote;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.JSObject;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Shared by the WebView and Android socket, independently of the OS notification
 * ledger. Only opaque IDs, event categories and timestamps are kept here.
 */
final class ThreadNotificationCenter {
    private static final long HOUR = 3_600_000L;
    private static final int EVENT_LIMIT = 150;
    private static final String PREFS = "thread_notification_center_v1";

    static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static synchronized boolean clear(Context context) {
        return preferences(context).edit().clear().commit();
    }

    static boolean record(Context context, String scope, String threadId, int id, String kind) {
        if (scope.isEmpty() || threadId == null || threadId.isEmpty()) return true;
        try {
            JSObject command = new JSObject().put("action", "record").put("scope", scope)
                .put("threadId", threadId).put("id", id).put("kind", kind);
            return apply(context, command, System.currentTimeMillis()).optBoolean("notify", true);
        } catch (JSONException | RuntimeException ignored) {
            // A journal failure must never prevent a pending task notification.
            return true;
        }
    }

    static synchronized JSObject apply(Context context, JSONObject command, long now) throws JSONException {
        String scope = command.getString("scope");
        if (!scope.matches("[A-Za-z0-9+/]{43}=")) throw new JSONException("Invalid binding");
        String action = command.getString("action");
        String thread = command.optString("threadId", "");
        boolean recording = "record".equals(action);
        boolean setting = "set".equals(action);
        boolean reading = "read".equals(action);
        if (!recording && !setting && !reading && !"snapshot".equals(action)) throw new JSONException("Invalid action");
        if (thread.length() > 512 || ((setting || recording) && thread.isEmpty())) throw new JSONException("Invalid thread");
        int id = command.optInt("id");
        String kind = command.optString("kind", "");
        boolean pending = "input".equals(kind) || "approval".equals(kind) || "queue".equals(kind);
        boolean ending = "completed".equals(kind) || "failed".equals(kind) || "quota".equals(kind) || "interrupted".equals(kind);
        if (recording && (id <= 0 || !(pending || ending || "compaction".equals(kind)))) throw new JSONException("Invalid event");

        SharedPreferences storage = preferences(context);
        String saved = storage.getString(scope, "{}");
        JSONObject state = new JSONObject(saved);
        JSONArray choices = state.optJSONArray("preferences");
        JSONArray nextChoices = new JSONArray();
        boolean notify = true;
        if (choices != null) for (int i = 0; i < choices.length(); i++) {
            JSONObject preference = choices.getJSONObject(i);
            if (preference.optLong("until", Long.MAX_VALUE) <= now) continue;
            if (thread.equals(preference.optString("threadId"))) {
                if (setting) continue;
                if (recording) {
                    String mode = preference.optString("mode");
                    if ("turn".equals(mode) && ending && preference.optInt("target") == id) continue;
                    notify = "pending".equals(mode) && pending;
                }
            }
            nextChoices.put(preference);
        }
        if (setting) {
            String mode = command.getString("mode");
            JSONObject choice = new JSONObject().put("threadId", thread).put("mode", mode);
            switch (mode) {
                case "mute": choice.put("until", now + HOUR); break;
                case "turn":
                    int target = command.getInt("target");
                    if (target <= 0) throw new JSONException("Missing turn");
                    choice.put("target", target).put("until", now + 24 * HOUR);
                    break;
                case "pending": case "default": break;
                default: throw new JSONException("Invalid preference");
            }
            if (!"default".equals(mode)) nextChoices.put(choice);
        }

        JSONArray selection = reading && command.has("selected") ? command.getJSONArray("selected") : null;
        if (selection != null && selection.length() > 150) throw new JSONException("Invalid selection");
        JSONArray events = state.optJSONArray("events");
        JSONArray recent = new JSONArray();
        boolean duplicate = false;
        if (events != null) for (int i = 0; i < events.length(); i++) {
            JSONObject entry = events.getJSONObject(i);
            long time = entry.optLong("at");
            if (time <= now - 14 * 24 * HOUR) continue;
            boolean same = thread.equals(entry.optString("threadId"));
            if (reading && (thread.isEmpty() || same) && time <= command.optLong("through")) {
                if (selection == null) entry.put("read", true);
                else for (int j = 0; j < selection.length(); j++) {
                    JSONObject match = selection.getJSONObject(j);
                    if (time == match.getLong("at") && entry.getInt("id") == match.getInt("id")
                            && entry.getString("threadId").equals(match.getString("threadId"))
                            && entry.getString("kind").equals(match.getString("kind"))) {
                        entry.put("read", true);
                        break;
                    }
                }
            }
            if (recording && same && entry.optInt("id") == id && kind.equals(entry.optString("kind"))
                    && (ending || now - time < 6 * 60_000L)) {
                duplicate = true;
                if (ending && entry.optBoolean("silent")) notify = false;
            }
            recent.put(entry);
        }
        if (recording && !duplicate) {
            JSONArray added = new JSONArray();
            added.put(new JSONObject().put("id", id).put("kind", kind).put("threadId", thread)
                .put("at", now).put("read", false).put("silent", !notify));
            for (int i = 0; i < recent.length() && added.length() < EVENT_LIMIT; i++) added.put(recent.get(i));
            recent = added;
        }
        JSObject result = new JSObject().put("events", recent).put("preferences", nextChoices);
        if (setting || recording || reading || !"{}".equals(saved)) {
            String encoded = result.toString();
            if (!encoded.equals(saved)) storage.edit().putString(scope, encoded).apply();
        }
        return result.put("notify", notify);
    }
}
