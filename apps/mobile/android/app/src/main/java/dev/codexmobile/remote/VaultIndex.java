package dev.codexmobile.remote;

import java.text.Collator;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Session-only list of source positions. Never index passwords or persist search terms. */
final class VaultIndex {
    private static String normalize(String text) {
        return Normalizer.normalize(text, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT);
    }

    static List<Integer> select(JSONArray entries, String query, boolean favoritesOnly) {
        String[] words = normalize(query).trim().split("\\s+");
        List<Integer> result = new ArrayList<>();
        outer: for (int i = 0; i < entries.length(); i++) {
            JSONObject entry = entries.optJSONObject(i);
            if (favoritesOnly && !entry.optBoolean("favorite")) continue;
            String searchable = normalize(entry.optString("title") + " " + entry.optString("account"));
            for (String word : words) if (!searchable.contains(word)) continue outer;
            result.add(i);
        }
        Collator byTitle = Collator.getInstance(Locale.CHINA);
        byTitle.setStrength(Collator.PRIMARY);
        result.sort((a, b) -> {
            JSONObject left = entries.optJSONObject(a), right = entries.optJSONObject(b);
            int pinned = Boolean.compare(right.optBoolean("favorite"), left.optBoolean("favorite"));
            return pinned != 0 ? pinned : byTitle.compare(left.optString("title"), right.optString("title"));
        });
        return result;
    }
}
