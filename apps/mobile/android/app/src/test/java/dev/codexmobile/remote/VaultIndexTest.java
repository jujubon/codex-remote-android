package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class VaultIndexTest {
    @Test public void favoriteAndFilteredResultsKeepSourcePositions() throws Exception {
        JSONArray data = new JSONArray()
                .put(new JSONObject().put("title", "Bravo").put("account", "demo").put("password", "unsearchable"))
                .put(new JSONObject().put("title", "Alpha").put("account", "example"))
                .put(new JSONObject().put("title", "Zeta").put("favorite", true));
        assertEquals(Arrays.asList(2, 1, 0), VaultIndex.select(data, "", false));
        assertEquals(Arrays.asList(2), VaultIndex.select(data, "", true));
        assertEquals(Arrays.asList(0), VaultIndex.select(data, "DEMO   Ｂｒ", false));
        assertEquals(0, VaultIndex.select(data, "unsearchable", false).size());
        assertEquals(0, VaultIndex.select(data, "demo", true).size());
        assertEquals("Bravo", data.getJSONObject(0).getString("title"));
    }

    @Test public void findsOneOfFiveHundredAndPreservesEqualNames() throws Exception {
        JSONArray data = new JSONArray();
        for (int i = 0; i < 500; i++) data.put(new JSONObject().put("title", "邮箱").put("account", "test" + i));
        assertEquals(Arrays.asList(499), VaultIndex.select(data, "邮箱 test499", false));
        assertEquals(Integer.valueOf(237), VaultIndex.select(data, "", false).get(237));
    }
}
