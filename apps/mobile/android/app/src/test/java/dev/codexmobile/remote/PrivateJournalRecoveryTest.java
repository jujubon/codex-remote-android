package dev.codexmobile.remote;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.UUID;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class PrivateJournalRecoveryTest {
    private final String id = UUID.randomUUID().toString();

    private JSONObject note(long at) throws Exception {
        return new JSONObject().put("id", id).put("editedAt", at).put("title", "标题")
                .put("text", "  第一行\n第二行\n").put("photos", new JSONArray().put("private"))
                .put("tags", new JSONArray().put("other")).put("pinned", true);
    }

    @Test public void revisionKeepsOnlyTextTitleAndIdentityInOrder() throws Exception {
        JSONArray history = new JSONArray();
        for (long i = 1; i <= 8; ++i) history = PrivateJournalPlugin.prependRevision(note(i), history);
        history = PrivateJournalPlugin.prependRevision(note(8), history);
        assertEquals(5, history.length());
        for (int i = 0; i < history.length(); ++i) {
            JSONObject version = history.getJSONObject(i);
            assertEquals(8L - i, version.getLong("editedAt"));
            assertEquals(id, version.getString("id"));
            assertEquals("标题", version.getString("title"));
            assertEquals("  第一行\n第二行\n", version.getString("text"));
            assertEquals(4, version.length());
        }
        JSONArray simultaneous = PrivateJournalPlugin.prependRevision(note(8).put("text", "changed"), history);
        assertEquals("changed", simultaneous.getJSONObject(0).getString("text"));
        assertEquals("  第一行\n第二行\n", simultaneous.getJSONObject(1).getString("text"));
    }

    @Test(expected = IllegalArgumentException.class)
    public void rejectsMixedJournalIdentities() throws Exception {
        PrivateJournalPlugin.prependRevision(note(2), new JSONArray().put(note(1).put("id", UUID.randomUUID().toString())));
    }

    @Test(expected = IllegalArgumentException.class)
    public void rejectsInvalidItemNames() throws Exception {
        PrivateJournalPlugin.textVersion(note(1).put("id", "../draft"));
    }

    @Test public void draftRoundTripsOnlyUnderItsOriginalFileIdentity() throws Exception {
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        byte[] text = PrivateJournalPlugin.textVersion(note(1)).toString().getBytes(StandardCharsets.UTF_8);
        byte[] context = (id + ".draft").getBytes(StandardCharsets.UTF_8);
        byte[] stored = PrivateFile.encrypt(key, text, context);
        assertArrayEquals(text, PrivateFile.decrypt(key, stored, context));
        try {
            PrivateFile.decrypt(key, stored, (id + ".versions").getBytes(StandardCharsets.UTF_8));
            fail("a draft must not open as a history file");
        } catch (GeneralSecurityException expected) {
            // A record is bound to its original type.
        }
    }
}
