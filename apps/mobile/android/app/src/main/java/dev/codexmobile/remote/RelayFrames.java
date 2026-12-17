package dev.codexmobile.remote;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class RelayFrames {
    static final int CHUNK = 96 * 1024;
    private final byte[] sendKey, readKey;
    private int sent, received;

    static byte[] utf8(String value) { return value.getBytes(StandardCharsets.UTF_8); }
    static byte[] digest(String token) throws GeneralSecurityException {
        return MessageDigest.getInstance("SHA-256").digest(utf8(token));
    }
    static String randomId() {
        byte[] value = new byte[16];
        new SecureRandom().nextBytes(value);
        return hex(value);
    }
    static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte b : bytes) text.append(Integer.toHexString((b & 255) + 256).substring(1));
        return text.toString();
    }
    private static byte[] hmac(byte[] key, byte[] data) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(data);
    }
    static String proof(byte[] key, String value) throws GeneralSecurityException {
        return hex(hmac(key, utf8(value)));
    }

    RelayFrames(byte[] secret, String sid, String challenge) throws GeneralSecurityException {
        // RFC 5869 HKDF-SHA256: one 32-byte expansion block for each direction.
        byte[] prk = hmac(utf8("rd1:" + sid + ":" + challenge), secret);
        sendKey = hmac(prk, utf8("mobile\001"));
        readKey = hmac(prk, utf8("pc\001"));
    }
    private Cipher cipher(int mode, byte[] key, int seq) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, new SecretKeySpec(key, "AES"),
                new GCMParameterSpec(128, ByteBuffer.allocate(12).putLong(0).putInt(seq).array()));
        return cipher;
    }
    byte[] seal(byte[] raw, int flags) throws GeneralSecurityException {
        return seal(raw, flags, System.currentTimeMillis());
    }
    byte[] seal(byte[] raw, int flags, long now) throws GeneralSecurityException {
        if (sent == Integer.MAX_VALUE || raw.length > CHUNK) throw new GeneralSecurityException();
        ByteBuffer out = ByteBuffer.allocate(raw.length + 29);
        out.putInt(++sent).putLong(now).put((byte)flags);
        Cipher cipher = cipher(Cipher.ENCRYPT_MODE, sendKey, sent);
        cipher.updateAAD(out.array(), 0, 13);
        return out.put(cipher.doFinal(raw)).array();
    }
    byte[] open(byte[] frame) throws GeneralSecurityException {
        return open(frame, System.currentTimeMillis());
    }
    byte[] open(byte[] frame, long now) throws GeneralSecurityException {
        if (frame.length < 29 || frame.length > CHUNK + 29) throw new GeneralSecurityException();
        ByteBuffer in = ByteBuffer.wrap(frame);
        int seq = in.getInt();
        if (seq <= received) return null;
        Cipher cipher = cipher(Cipher.DECRYPT_MODE, readKey, seq);
        cipher.updateAAD(frame, 0, 13);
        byte[] bytes = cipher.doFinal(frame, 13, frame.length - 13);
        long stamp = in.getLong();
        if (seq != received + 1 || stamp < now - 60000 || stamp > now + 60000) throw new GeneralSecurityException();
        received = seq;
        return bytes;
    }
}
