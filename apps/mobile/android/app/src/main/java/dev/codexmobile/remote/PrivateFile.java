package dev.codexmobile.remote;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class PrivateFile {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final int IV_BYTES = 12;

    private PrivateFile() {}

    static SecretKey deviceKey(String alias, boolean create, boolean authenticated) throws Exception {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        if (store.getKey(alias, null) instanceof SecretKey key) return key;
        if (!create) throw new GeneralSecurityException("Missing device key");
        KeyGenParameterSpec.Builder settings = new KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256);
        if (authenticated) {
            settings.setUserAuthenticationRequired(true);
            settings.setUserAuthenticationParameters(60,
                    KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(settings.build());
        return generator.generateKey();
    }

    static byte[] encrypt(SecretKey key, byte[] clear, byte[] context) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        cipher.updateAAD(context);
        byte[] iv = cipher.getIV();
        if (iv.length != IV_BYTES) throw new GeneralSecurityException("Invalid IV");
        byte[] payload = cipher.doFinal(clear);
        byte[] result = Arrays.copyOf(iv, IV_BYTES + payload.length);
        System.arraycopy(payload, 0, result, IV_BYTES, payload.length);
        return result;
    }

    static byte[] decrypt(SecretKey key, byte[] sealed, byte[] context) throws GeneralSecurityException {
        if (sealed.length < IV_BYTES + 16) throw new GeneralSecurityException("Invalid encrypted data");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, sealed, 0, IV_BYTES));
        cipher.updateAAD(context);
        return cipher.doFinal(sealed, IV_BYTES, sealed.length - IV_BYTES);
    }

    static void write(File file, byte[] payload) throws IOException {
        File parent = file.getParentFile();
        if (parent == null || (!parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()))
            throw new IOException("Private storage unavailable");
        AtomicFile atomic = new AtomicFile(file);
        FileOutputStream output = atomic.startWrite();
        try {
            output.write(payload);
            atomic.finishWrite(output);
        } catch (IOException error) {
            atomic.failWrite(output);
            throw error;
        }
    }

    static byte[] read(File file) throws IOException { return new AtomicFile(file).readFully(); }
}
