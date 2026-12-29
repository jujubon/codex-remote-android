package dev.codexmobile.remote;

import android.app.Activity;
import android.content.Intent;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "TrainingBackup")
public class TrainingBackupPlugin extends Plugin {
    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("name", "");
        String data = call.getString("data", "");
        if (!name.matches("RoveDock-(?:Training|Personal|Connection)-\\d{4}-\\d{2}-\\d{2}(?:-\\d{1,4})?\\.json") || data.isEmpty() || data.length() > 8_000_000) {
            call.reject("保存的文件无效。");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/json").putExtra(Intent.EXTRA_TITLE, name);
        try { startActivityForResult(call, intent, "writeSelectedDocument"); }
        catch (RuntimeException error) { call.reject("无法打开系统文件保存界面。", error); }
    }

    @ActivityCallback
    private void writeSelectedDocument(PluginCall call, ActivityResult result) {
        if (call == null) return;
        var document = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || document == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        getBridge().execute(() -> {
            try (var stream = getContext().getContentResolver().openOutputStream(document, "wt")) {
                if (stream == null) throw new IOException("Destination unavailable");
                stream.write(call.getString("data", "").getBytes(StandardCharsets.UTF_8));
                stream.flush();
            } catch (IOException | RuntimeException error) {
                call.reject("文件写入失败。", error);
                return;
            }
            call.resolve(new JSObject().put("saved", true));
        });
    }
}
