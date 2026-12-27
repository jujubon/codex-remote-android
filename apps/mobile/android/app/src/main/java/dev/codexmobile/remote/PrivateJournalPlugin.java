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
    // Replies have their own key and directory. They never appear in the journal, widget or backup.
    @PluginMethod
    public synchronized void mailDraft(PluginCall call) {
        try {
            String alias = "rovedock.mail-drafts.v1";
            String scope = call.getString("scope", "");
            String operation = call.getString("operation", "");
            File folder = new File(getContext().getNoBackupFilesDir(), "mail-drafts");
            if (!scope.matches("[a-z0-9]{1,12}") && !("clearAll".equals(operation) && scope.isEmpty()))
                throw new IllegalArgumentException();
            if ("clear".equals(operation) || "clearAll".equals(operation)) {
                File[] records = folder.listFiles((dir, name) -> name.matches("[a-z0-9]{1,12}-[a-f0-9]{64}\\.reply")
                        && (scope.isEmpty() || name.startsWith(scope + "-")));
                if (records == null && folder.exists()) throw new IOException();
                if (records != null) for (File record : records) {
                    new AtomicFile(record).delete();
                    if (record.exists()) throw new IOException();
                }
                call.resolve();
                return;
            }
            String id = call.getString("id", "");
            if (!id.matches("[a-f0-9]{64}")) throw new IllegalArgumentException();
            File file = new File(folder, scope + "-" + id + ".reply");
            JSObject response = new JSObject();
            if ("read".equals(operation)) {
                if (file.isFile()) response.put("text", new String(read(file, PrivateFile.deviceKey(alias, false, false)), StandardCharsets.UTF_8));
            } else if ("write".equals(operation)) {
                byte[] bytes = call.getString("text", "").getBytes(StandardCharsets.UTF_8);
                if (bytes.length == 0 || bytes.length > 256_000) throw new IllegalArgumentException();
                write(file, PrivateFile.deviceKey(alias, true, false), bytes);
            } else if ("discard".equals(operation)) {
                new AtomicFile(file).delete();
                if (file.exists()) throw new IOException();
            } else throw new IllegalArgumentException();
            call.resolve(response);
        } catch (Exception failure) { call.reject("未能读写本机邮件草稿。"); }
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

    private File revisionFile(String noteId) { return new File(root(), id(noteId) + ".versions"); }
    private File draftFile(String noteId) { return new File(root(), id(noteId) + ".draft"); }

    private JSONObject json(File file, SecretKey key) throws Exception {
        return new JSONObject(new String(read(file, key), StandardCharsets.UTF_8));
    }

    // Only title and body are versioned. Removed photos are never copied to revisions.
    static JSONObject textVersion(JSONObject note) throws Exception {
        String title = note.optString("title", "");
        String text = note.optString("text", "");
        if (title.length() > 120 || text.length() > 8000) throw new IllegalArgumentException();
        return new JSONObject().put("id", id(note.getString("id"))).put("title", title).put("text", text)
                .put("editedAt", note.optLong("editedAt", System.currentTimeMillis()));
    }

    private JSONArray versions(String noteId, SecretKey key) throws Exception {
        File file = revisionFile(noteId);
        return file.isFile() ? new JSONArray(new String(read(file, key), StandardCharsets.UTF_8)) : new JSONArray();
    }

    private void rememberText(String noteId, JSONObject next, SecretKey key) throws Exception {
        File file = record(noteId);
        if (!file.isFile() || !"note".equals(next.optString("kind"))) return;
        JSONObject old = json(file, key);
        if (old.has("removedAt") || !"note".equals(old.optString("kind"))) throw new IllegalArgumentException();
        if (old.optString("title").equals(next.optString("title")) && old.optString("text").equals(next.optString("text"))) return;
        JSONArray recent = prependRevision(old, versions(noteId, key));
        write(revisionFile(noteId), key, recent.toString().getBytes(StandardCharsets.UTF_8));
    }

    static JSONArray prependRevision(JSONObject old, JSONArray previous) throws Exception {
        JSONObject current = textVersion(old);
        JSONArray recent = new JSONArray().put(current);
        for (int i = 0; i < previous.length() && recent.length() < 5; ++i) {
            JSONObject entry = textVersion(previous.getJSONObject(i));
            if (!entry.getString("id").equals(current.getString("id"))) throw new IllegalArgumentException();
            if (entry.getLong("editedAt") == current.getLong("editedAt")
                    && entry.getString("title").equals(current.getString("title"))
                    && entry.getString("text").equals(current.getString("text"))) continue;
            recent.put(entry);
        }
        return recent;
    }

    @PluginMethod
    public synchronized void journalShelf(PluginCall call) {
        try {
            String operation = call.getString("operation", "");
            if ("drafts".equals(operation)) {
                JSArray entries = new JSArray();
                int skipped = 0;
                File[] drafts = root().listFiles((dir, name) -> name.endsWith(".draft"));
                if (drafts != null && drafts.length > 0) {
                    SecretKey key = PrivateFile.deviceKey(KEY, false, false);
                    for (File file : drafts) {
                        try {
                            JSONObject draft = textVersion(json(file, key));
                            if (!file.getName().equals(draft.getString("id") + ".draft")) throw new IOException();
                            entries.put(draft);
                        } catch (Exception unreadable) { skipped++; }
                    }
                }
                call.resolve(new JSObject().put("items", entries).put("skipped", skipped));
                return;
            }
            String noteId = id(call.getString("id"));
            if ("discard".equals(operation)) {
                new AtomicFile(draftFile(noteId)).delete();
                if (draftFile(noteId).exists()) throw new IOException("Draft remains");
                call.resolve();
                return;
            }
            SecretKey key = PrivateFile.deviceKey(KEY, "draft".equals(operation) && records().length == 0, false);
            if ("draft".equals(operation)) {
                if (!root().isDirectory() && !root().mkdirs()) throw new IOException("Unavailable");
                JSONObject draft = textVersion(call.getObject("draft"));
                if (!noteId.equals(draft.getString("id"))) throw new IllegalArgumentException();
                write(draftFile(noteId), key, draft.toString().getBytes(StandardCharsets.UTF_8));
            } else if ("history".equals(operation)) {
                call.resolve(new JSObject().put("items", versions(noteId, key)));
                return;
            } else if ("trash".equals(operation) || "restore".equals(operation)) {
                File file = record(noteId);
                JSONObject note = json(file, key);
                if (!"note".equals(note.optString("kind"))) throw new IllegalArgumentException();
                if ("trash".equals(operation)) note.put("removedAt", System.currentTimeMillis());
                else note.remove("removedAt");
                write(file, key, note.toString().getBytes(StandardCharsets.UTF_8));
            } else throw new IllegalArgumentException();
            call.resolve();
        } catch (Exception failure) { call.reject("本机备忘录恢复区暂时不可用，请重试。"); }
    }

    @PluginMethod
    public synchronized void list(PluginCall call) {
        try {
            JSArray entries = new JSArray();
            File[] files = records();
            if (files.length > 0) {
                SecretKey key = PrivateFile.deviceKey(KEY, false, false);
                boolean trash = Boolean.TRUE.equals(call.getBoolean("trash"));
                for (File file : files) {
                    JSONObject note = json(file, key);
                    if (Boolean.TRUE.equals(call.getBoolean("includeTrash")) || note.has("removedAt") == trash) entries.put(note);
                }
            }
            JSObject result = new JSObject().put("notes", entries);
            if (Boolean.TRUE.equals(call.getBoolean("includeTrash"))) {
                JSArray reserved = new JSArray();
                File[] drafts = root().listFiles((dir, name) -> name.endsWith(".draft"));
                if (drafts != null) for (File file : drafts) {
                    String name = file.getName();
                    reserved.put(name.substring(0, name.length() - ".draft".length()));
                }
                result.put("draftIds", reserved);
            }
            call.resolve(result);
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
            if (note == null || note.has("removedAt")) throw new IllegalArgumentException();
            String noteId = id(note.getString("id"));
            File file = record(noteId);
            if (Boolean.TRUE.equals(call.getBoolean("insertOnly")) && (file.exists() || draftFile(noteId).exists())) {
                call.resolve(new JSObject().put("skipped", true));
                return;
            }
            File[] current = records();
            if (!file.exists() && current.length >= MAX_NOTES) { call.reject("本机记录已达 500 条，含回收站。请先备份并整理。"); return; }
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
            rememberText(noteId, note, key);
            write(file, key, metadata);
            invalidateObservation(noteId);
            committed = true;
            if ("note".equals(note.optString("kind"))) new AtomicFile(draftFile(noteId)).delete();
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
            new AtomicFile(revisionFile(noteId)).delete();
            new AtomicFile(draftFile(noteId)).delete();
            if (revisionFile(noteId).exists() || draftFile(noteId).exists()) throw new IOException("Recovery data remains");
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
