package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class VaultStorageTest {
    @Test public void backupCanRestoreWithoutDeviceKeyAndRejectsTampering() throws Exception {
        byte[] clear = ("[{\"id\":\"5f4e4a20-c8ac-47fe-b2d5-11ff8067d2a1\",\"title\":\"test\","
                + "\"account\":\"test-only\",\"password\":\"synthetic-secret\"}]").getBytes(StandardCharsets.UTF_8);
        char[] password = "a separate backup phrase".toCharArray();
        byte[] backup = VaultStorage.exportBackup(clear, password);
        assertFalse(Arrays.equals(backup, VaultStorage.exportBackup(clear, password)));
        assertFalse(new String(backup, StandardCharsets.UTF_8).contains("synthetic-secret"));
        assertEquals("synthetic-secret", VaultStorage.importBackup(backup, password).getJSONObject(0).getString("password"));
        assertThrows(GeneralSecurityException.class, () -> VaultStorage.importBackup(backup, "wrong backup password".toCharArray()));
        backup[backup.length - 1] ^= 1;
        assertThrows(GeneralSecurityException.class, () -> VaultStorage.importBackup(backup, password));
    }
}
