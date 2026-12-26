package dev.codexmobile.remote;

import android.content.ContentValues;
import android.content.Intent;
import android.app.Activity;
import android.speech.RecognizerIntent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.annotation.ActivityCallback;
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
    private File observation() { return new File(root(), "training-observation.enc"); }

    private void invalidateObservation(String noteId) {
        if (!observation().isFile()) return;
        try {
            var data = new JSONObject(new String(read(observation(), PrivateFile.deviceKey(KEY, false, false)), StandardCharsets.UTF_8));
            JSONArray ids = data.getJSONArray("noteIds");
            for (int i = 0; i < ids.length(); i++) {
                if (noteId.equals(ids.getString(i))) {
                    new AtomicFile(observation()).delete();
                    return;
                }
            }
        } catch (Exception unreadable) { new AtomicFile(observation()).delete(); }
    }

    @PluginMethod
    public synchronized void trainingObservation(PluginCall call) {
        try {
            File file = observation();
            String scope = call.getString("scope", "");
            if (!scope.matches("[a-z0-9]{1,12}")) throw new IllegalArgumentException();
            JSObject response = new JSObject();
            if (Boolean.TRUE.equals(call.getBoolean("clear"))) {
                new AtomicFile(file).delete();
            } else if (call.getObject("evidence") != null) {
                JSONArray ids = call.getArray("noteIds", new JSArray());
                if (ids.length() < 2 || ids.length() > MAX_NOTES) throw new IllegalArgumentException();
                for (int i = 0; i < ids.length(); i++)
                    if (!record(ids.getString(i)).isFile()) throw new IllegalArgumentException();
                var data = new JSONObject().put("scope", scope).put("evidence", call.getObject("evidence")).put("noteIds", ids);
                byte[] bytes = data.toString().getBytes(StandardCharsets.UTF_8);
                if (bytes.length > 48000) throw new IllegalArgumentException();
                write(file, PrivateFile.deviceKey(KEY, false, false), bytes);
            } else if (file.isFile()) {
                var data = new JSONObject(new String(read(file, PrivateFile.deviceKey(KEY, false, false)), StandardCharsets.UTF_8));
                if (scope.equals(data.optString("scope"))) response.put("evidence", data.getJSONObject("evidence"));
            }
            call.resolve(response);
        } catch (Exception failure) { call.reject("照片观察未能保存或读取。"); }
    }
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

    // User-initiated system dictation. No microphone permission, recording or background listener.
    @PluginMethod
    public void dictate(PluginCall call) {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                .putExtra(RecognizerIntent.EXTRA_PROMPT, "说出要追加到备忘录的内容");
        try { startActivityForResult(call, intent, "finishDictation"); }
        catch (RuntimeException ex) { call.reject("当前手机没有可用的系统听写服务，请使用键盘语音输入。"); }
    }

    @ActivityCallback
    private void finishDictation(PluginCall call, ActivityResult result) {
        if (call == null) return;
        var data = result.getData();
        var words = result.getResultCode() == Activity.RESULT_OK && data != null
                ? data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
        String text = words == null || words.isEmpty() || words.get(0) == null ? "" : words.get(0);
        call.resolve(new JSObject().put("text", text));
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
            if (Boolean.TRUE.equals(call.getBoolean("insertOnly")) && file.exists()) {
                call.resolve(new JSObject().put("skipped", true));
                return;
            }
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
            invalidateObservation(noteId);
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
            invalidateObservation(noteId);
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
