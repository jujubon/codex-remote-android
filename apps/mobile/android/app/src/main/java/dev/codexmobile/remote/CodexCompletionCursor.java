package dev.codexmobile.remote;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONException;
import org.json.JSONObject;

/** Acknowledged completion position, separate from the live Service's notification state. */
final class CodexCompletionCursor {
    private final SharedPreferences preferences;

    CodexCompletionCursor(Context context) {
        preferences = context.getSharedPreferences("codex_completion_cursor_v1", Context.MODE_PRIVATE);
    }

    JSONObject resume(String fingerprint) {
        JSONObject request = read(fingerprint);
        try {
            request.put("type", "completion.resume");
        } catch (JSONException ignored) { }
        return request;
    }

    long acknowledged(String fingerprint, String generation) {
        JSONObject value = read(fingerprint);
        return generation.equals(value.optString("generation")) ? value.optLong("after", 0) : 0;
    }

    boolean acknowledge(String fingerprint, String generation, long sequence) {
        if (fingerprint.isEmpty()) return false;
        try {
            JSONObject value = new JSONObject().put("generation", generation).put("after", sequence);
            return preferences.edit().putString(fingerprint, value.toString()).commit();
        } catch (JSONException error) {
            return false;
        }
    }

    boolean clear() { return preferences.edit().clear().commit(); }

    private JSONObject read(String fingerprint) {
        try {
            return new JSONObject(preferences.getString(fingerprint, "{}"));
        } catch (JSONException error) {
            return new JSONObject();
        }
    }
}
