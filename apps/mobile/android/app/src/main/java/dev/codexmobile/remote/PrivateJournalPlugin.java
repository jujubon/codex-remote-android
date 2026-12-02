package dev.codexmobile.remote;

import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.AtomicFile;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

import javax.crypto.SecretKey;

@CapacitorPlugin(name = "PrivateJournal")
public final class PrivateJournalPlugin extends Plugin {
    private static final String KEY = "rovedock.private-journal.v1";
    private static final int MAX_PHOTO_BYTES = 750_000;
    private static final int MAX_NOTES = 500;

    private File root() { return new File(getContext().getNoBackupFilesDir(), "private-journal"); }

    private static String id(String value) {
        if (value == null || !value.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"))
            throw new IllegalArgumentException("Invalid item identity");
        return value;
    }

    private File record(String note) { return new File(root(), id(note) + ".note"); }
    private File image(String note, String photo) { return new File(root(), id(note) + "-" + id(photo) + ".jpg"); }
    private static byte[] context(File file) { return file.getName().getBytes(StandardCharsets.UTF_8); }
    private byte[] read(File file, SecretKey key) throws Exception { return PrivateFile.decrypt(key, PrivateFile.read(file), context(file)); }
    private void write(File file, SecretKey key, byte[] value) throws Exception {
        PrivateFile.write(file, PrivateFile.encrypt(key, value, context(file)));
    }

    private File[] records() {
        File[] records = root().listFiles((dir, name) -> name.endsWith(".note"));
        return records != null ? records : new File[0];
    }

    @PluginMethod
    public synchronized void list(PluginCall call) {
        try {
            JSArray entries = new JSArray();
            File[] files = records();
            if (files.length > 0) {
                SecretKey key = PrivateFile.deviceKey(KEY, false, false);
                for (File file : files) entries.put(new JSONObject(new String(read(file, key), StandardCharsets.UTF_8)));
            }
            call.resolve(new JSObject().put("notes", entries));
        } catch (Exception failure) { call.reject("无法读取本机备忘录。"); }
    }

    @PluginMethod
    public synchronized void photo(PluginCall call) {
        try {
            File file = image(call.getString("noteId"), call.getString("photoId"));
            call.resolve(new JSObject().put("data", Base64.encodeToString(
                    read(file, PrivateFile.deviceKey(KEY, false, false)), Base64.NO_WRAP)));
        } catch (Exception failure) { call.reject("照片无法读取。"); }
    }

    @PluginMethod
    public synchronized void exportPhoto(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29) { call.reject("需要 Android 10 或更高版本才能导出到相册。"); return; }
        Uri saved = null;
        var resolver = getContext().getContentResolver();
        try {
            File file = image(call.getString("noteId"), call.getString("photoId"));
            byte[] jpeg = read(file, PrivateFile.deviceKey(KEY, false, false));
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, "RoveDock-" + System.currentTimeMillis() + ".jpg");
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
            values.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/RoveDock");
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
            saved = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (saved == null) throw new IOException("Gallery unavailable");
            try (OutputStream output = resolver.openOutputStream(saved)) {
                if (output == null) throw new IOException("Gallery unavailable");
                output.write(jpeg);
            }
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            if (resolver.update(saved, values, null, null) != 1) throw new IOException("Gallery did not confirm");
            call.resolve();
        } catch (Exception failure) {
            if (saved != null) {
                try { resolver.delete(saved, null, null); } catch (RuntimeException ignored) {}
            }
            call.reject("照片没能导出到相册。");
        }
    }

    @PluginMethod
    public synchronized void save(PluginCall call) {
        Set<File> added = new HashSet<>();
        boolean committed = false;
        try {
            JSObject note = call.getObject("note");
            if (note == null) throw new IllegalArgumentException();
            String noteId = id(note.getString("id"));
            File file = record(noteId);
            File[] current = records();
            if (!file.exists() && current.length >= MAX_NOTES) { call.reject("备忘录已达 500 条。"); return; }
            byte[] metadata = note.toString().getBytes(StandardCharsets.UTF_8);
            JSONArray photos = note.getJSONArray("photos");
            if (metadata.length > 48_000 || photos.length() > 3) throw new IllegalArgumentException();
            JSONArray supplied = call.getArray("images", new JSArray());
            if (supplied.length() > photos.length()) throw new IllegalArgumentException();
            Set<String> referenced = new HashSet<>();
            for (int i = 0; i < photos.length(); i++) {
                if (!referenced.add(id(photos.getJSONObject(i).getString("id")))) throw new IllegalArgumentException();
            }
            SecretKey key = PrivateFile.deviceKey(KEY, current.length == 0, false);
            for (int i = 0; i < supplied.length(); i++) {
                JSONObject photo = supplied.getJSONObject(i);
                String photoId = id(photo.getString("id"));
                File target = image(noteId, photoId);
                String encoded = photo.getString("data");
                if (!referenced.contains(photoId) || target.exists() || encoded.length() > 1_000_000)
                    throw new IllegalArgumentException();
                byte[] jpeg = Base64.decode(encoded, Base64.NO_WRAP);
                if (jpeg.length < 4 || jpeg.length > MAX_PHOTO_BYTES || jpeg[0] != (byte) 0xff || jpeg[1] != (byte) 0xd8)
                    throw new IllegalArgumentException();
                write(target, key, jpeg);
                added.add(target);
            }
            for (String photoId : referenced) if (!image(noteId, photoId).isFile()) throw new IllegalArgumentException();
            write(file, key, metadata);
            committed = true;
            pruneImages(noteId, referenced);
            call.resolve();
        } catch (Exception failure) { call.reject("无法保存备忘录，请重试。"); }
        finally { if (!committed) for (File file : added) new AtomicFile(file).delete(); }
    }

    @PluginMethod
    public synchronized void remove(PluginCall call) {
        try {
            String noteId = id(call.getString("id"));
            File file = record(noteId);
            new AtomicFile(file).delete();
            if (file.exists()) throw new IllegalStateException();
            pruneImages(noteId, java.util.Collections.emptySet());
            call.resolve();
        } catch (Exception failure) { call.reject("无法删除备忘录。"); }
    }

    private void pruneImages(String noteId, Set<String> keep) {
        File[] files = root().listFiles((dir, name) -> name.startsWith(noteId + "-") && name.endsWith(".jpg"));
        if (files == null) return;
        for (File file : files) {
            String name = file.getName();
            if (!keep.contains(name.substring(noteId.length() + 1, name.length() - 4))) new AtomicFile(file).delete();
        }
    }

    @PluginMethod
    public void openVault(PluginCall call) {
        if (android.os.Build.VERSION.SDK_INT < 30) { call.reject("密码箱需要 Android 11 或更高版本。"); return; }
        getActivity().runOnUiThread(() -> {
            getActivity().startActivity(new Intent(getContext(), VaultActivity.class));
            call.resolve();
        });
    }
}
