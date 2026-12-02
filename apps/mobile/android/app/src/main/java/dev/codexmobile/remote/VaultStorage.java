package dev.codexmobile.remote;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

final class VaultStorage {
    static final int MAX_BYTES = 1_500_000;
    private static final byte[] KEY_CONTEXT = "rovedock.vault.sealed-key.v1".getBytes(StandardCharsets.UTF_8);
    private static final byte[] RECORD_CONTEXT = "rovedock.vault.records.v1".getBytes(StandardCharsets.UTF_8);
    private static final byte[] BACKUP_MAGIC = "ROVEDOCK-VAULT-1".getBytes(StandardCharsets.US_ASCII);
    private static final int SALT_BYTES = 16;
    private final File wrappedKey;
    private final File database;

    VaultStorage(Context context) {
        File directory = new File(context.getNoBackupFilesDir(), "password-vault");
        wrappedKey = new File(directory, "wrapped-key");
        database = new File(directory, "entries");
    }

    SecretKey unlock() throws Exception {
        boolean existing = wrappedKey.isFile();
        if (!existing && database.exists()) throw new GeneralSecurityException("Missing vault key");
        SecretKey device = PrivateFile.deviceKey("rovedock.password-vault.v1", !existing, true);
        byte[] raw;
        if (existing) {
            raw = PrivateFile.decrypt(device, PrivateFile.read(wrappedKey), KEY_CONTEXT);
        } else {
            raw = new byte[32];
            new SecureRandom().nextBytes(raw);
        }
        try {
            if (raw.length != 32) throw new GeneralSecurityException("Invalid key");
            if (!existing) PrivateFile.write(wrappedKey, PrivateFile.encrypt(device, raw, KEY_CONTEXT));
            return new SecretKeySpec(raw, "AES");
        } finally { Arrays.fill(raw, (byte) 0); }
    }

    JSONArray load(SecretKey key) throws Exception {
        return database.isFile() ? parse(PrivateFile.decrypt(key, PrivateFile.read(database), RECORD_CONTEXT)) : new JSONArray();
    }

    void save(SecretKey key, JSONArray entries) throws Exception {
        byte[] clear = entries.toString().getBytes(StandardCharsets.UTF_8);
        try {
            parse(clear.clone());
            PrivateFile.write(database, PrivateFile.encrypt(key, clear, RECORD_CONTEXT));
        } finally { Arrays.fill(clear, (byte) 0); }
    }

    static JSONArray parse(byte[] clear) throws Exception {
        try {
            if (clear.length > MAX_BYTES - 128) throw new GeneralSecurityException("Vault size limit");
            JSONArray entries = new JSONArray(new String(clear, StandardCharsets.UTF_8));
            if (entries.length() > 500) throw new GeneralSecurityException("Too many entries");
            Set<String> ids = new HashSet<>();
            for (int index = 0; index < entries.length(); index++) {
                JSONObject item = entries.getJSONObject(index);
                String id = item.getString("id");
                if (!id.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}") || !ids.add(id)
                        || item.getString("title").trim().isEmpty() || item.getString("title").length() > 120
                        || item.getString("account").length() > 320 || item.getString("password").isEmpty()
                        || item.getString("password").length() > 512) throw new GeneralSecurityException("Invalid record");
            }
            return entries;
        } finally { Arrays.fill(clear, (byte) 0); }
    }

    static byte[] exportBackup(byte[] clear, char[] password) throws Exception {
        byte[] salt = new byte[SALT_BYTES];
        new SecureRandom().nextBytes(salt);
        byte[] header = Arrays.copyOf(BACKUP_MAGIC, BACKUP_MAGIC.length + salt.length);
        System.arraycopy(salt, 0, header, BACKUP_MAGIC.length, salt.length);
        byte[] ciphertext = PrivateFile.encrypt(backupKey(password, salt), clear, header);
        byte[] backup = Arrays.copyOf(header, header.length + ciphertext.length);
        System.arraycopy(ciphertext, 0, backup, header.length, ciphertext.length);
        return backup;
    }

    static JSONArray importBackup(byte[] backup, char[] password) throws Exception {
        int headerLength = BACKUP_MAGIC.length + SALT_BYTES;
        if (backup.length <= headerLength || backup.length > MAX_BYTES
                || !Arrays.equals(BACKUP_MAGIC, Arrays.copyOf(backup, BACKUP_MAGIC.length)))
            throw new GeneralSecurityException("Unrecognized backup");
        byte[] salt = Arrays.copyOfRange(backup, BACKUP_MAGIC.length, headerLength);
        return parse(PrivateFile.decrypt(backupKey(password, salt),
                Arrays.copyOfRange(backup, headerLength, backup.length), Arrays.copyOf(backup, headerLength)));
    }

    private static SecretKey backupKey(char[] password, byte[] salt) throws GeneralSecurityException {
        if (password.length < 12 || password.length > 128) throw new GeneralSecurityException("Invalid backup password");
        PBEKeySpec specification = new PBEKeySpec(password, salt, 600_000, 256);
        byte[] key = null;
        try {
            key = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(specification).getEncoded();
            return new SecretKeySpec(key, "AES");
        } finally {
            specification.clearPassword();
            if (key != null) Arrays.fill(key, (byte) 0);
        }
    }
}
