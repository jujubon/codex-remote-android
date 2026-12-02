package dev.codexmobile.remote;

import android.content.ClipData;
import android.content.ClipboardManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "DeviceClipboard")
public class DeviceClipboardPlugin extends Plugin {
    @PluginMethod
    public void read(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!getActivity().hasWindowFocus()) {
                call.reject("请回到「" + getContext().getString(R.string.app_name) + "」后再读取手机剪贴板。");
                return;
            }
            ClipboardManager clipboard = getActivity().getSystemService(ClipboardManager.class);
            ClipData clip = clipboard.getPrimaryClip();
            if (clip != null && String.valueOf(clip.getDescription().getLabel()).startsWith(VaultActivity.CLIP_LABEL)) {
                call.reject("密码箱复制的内容不能发送到电脑。");
                return;
            }
            CharSequence text = clip != null && clip.getItemCount() > 0 ? clip.getItemAt(0).getText() : null;
            JSObject result = new JSObject();
            result.put("text", text == null ? "" : text.toString());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        String text = call.getString("text");
        if (text == null) {
            call.reject("手机剪贴板需要纯文本。");
            return;
        }
        getActivity().runOnUiThread(() -> {
            ClipboardManager clipboard = getActivity().getSystemService(ClipboardManager.class);
            clipboard.setPrimaryClip(ClipData.newPlainText(getContext().getString(R.string.app_name), text));
            call.resolve();
        });
    }
}
