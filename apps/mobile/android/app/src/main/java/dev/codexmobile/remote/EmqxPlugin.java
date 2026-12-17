package dev.codexmobile.remote;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ConcurrentHashMap;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

@CapacitorPlugin(name = "Emqx")
public final class EmqxPlugin extends Plugin {
    private final ConcurrentHashMap<String,EmqxSocket> sockets = new ConcurrentHashMap<>();

    @PluginMethod public void connect(PluginCall call) {
        String id = call.getString("id");
        if (id == null || sockets.size() >= 3) { call.reject("备用连接繁忙"); return; }
        EmqxSocket socket = new EmqxSocket(getContext(), new WebSocketListener() {
            @Override public void onMessage(WebSocket ws, String text) {
                if (sockets.get(id) != ws) return;
                JSObject data = new JSObject();
                data.put("id",id);
                data.put("text",text);
                notifyListeners("frame",data);
            }
            @Override public void onClosed(WebSocket ws, int code, String reason) {
                if (!sockets.remove(id,ws)) return;
                JSObject data = new JSObject();
                data.put("id",id);
                data.put("code",code);
                data.put("reason",reason);
                notifyListeners("frame",data);
            }
        });
        if (sockets.putIfAbsent(id,socket) != null) { call.reject("重复连接"); return; }
        socket.start();
        call.resolve();
    }

    @PluginMethod public void send(PluginCall call) {
        EmqxSocket socket = sockets.get(call.getString("id",""));
        String text = call.getString("text");
        if (socket == null || text == null || !socket.send(text)) call.reject("备用连接不可用");
        else call.resolve();
    }

    @PluginMethod public void close(PluginCall call) {
        EmqxSocket socket = sockets.remove(call.getString("id",""));
        if (socket != null) socket.cancel();
        call.resolve();
    }

    @Override protected void handleOnDestroy() {
        for (EmqxSocket socket : sockets.values()) socket.cancel();
        sockets.clear();
    }
}
