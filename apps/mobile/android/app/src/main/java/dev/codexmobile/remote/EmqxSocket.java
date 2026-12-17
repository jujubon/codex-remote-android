package dev.codexmobile.remote;

import static dev.codexmobile.remote.RelayFrames.utf8;

import android.content.Context;
import android.os.SystemClock;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.zip.GZIPInputStream;
import okhttp3.Request;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.eclipse.paho.client.mqttv3.*;
import org.eclipse.paho.client.mqttv3.persist.MemoryPersistence;
import org.json.JSONObject;

// One clean MQTT session per foreground/background connection. No persistent publish queue.
final class EmqxSocket implements WebSocket {
    static final String KEY = "codex.remote.emqx-v1";
    private static final int MAX = 8 * 1024 * 1024;
    private final Context context;
    private final WebSocketListener listener;
    private final boolean notificationsOnly;
    private final String sid = RelayFrames.randomId();
    private final String down = "rovedock/v1/pc/relay/" + sid;
    private final String up = "rovedock/v1/mobile/relay/" + sid;
    private final ScheduledThreadPoolExecutor worker = new ScheduledThreadPoolExecutor(1);
    private final AtomicBoolean closed = new AtomicBoolean();
    private final AtomicLong queued = new AtomicLong();
    private MqttAsyncClient broker;
    private RelayFrames frames;
    private String token;
    private byte[] secret;
    private ByteArrayOutputStream chunks = new ByteArrayOutputStream();
    private long lastReply;
    private String step = "读取备用设置";

    EmqxSocket(Context context, WebSocketListener listener) {
        this(context, listener, false);
    }
    EmqxSocket(Context context, WebSocketListener listener, boolean notificationsOnly) {
        this.notificationsOnly = notificationsOnly;
        this.context = context.getApplicationContext();
        this.listener = listener;
    }

    interface Task { void run() throws Exception; }
    private void submit(Task task) {
        if (closed.get()) return;
        try {
            worker.execute(() -> {
                if (closed.get()) return;
                try { task.run(); }
                catch (Exception ex) { finish(1006, step + "失败"); }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) { }
    }

    void start() {
        submit(() -> {
            String saved = SecureTokenPlugin.readStoredValue(context, KEY);
            token = SecureTokenPlugin.readStoredValue(context, "codex.remote.pairing-token");
            if (saved == null || token == null || token.isEmpty()) throw new IOException();
            JSONObject credentials = new JSONObject(saved);
            String host = credentials.getString("host");
            if (!host.matches("^(?:[a-z0-9][a-z0-9-]{0,62}\\.){1,6}emqxsl\\.(cn|com)$")) throw new IOException();
            secret = RelayFrames.digest(token);
            if (!RelayFrames.hex(secret).equals(credentials.optString("binding"))) throw new IOException();
            String id = token.matches("cmrd1\\.[0-9a-f]{32}\\.[0-9a-f]{64}") ? token.substring(6,38) : "owner";
            step = "EMQX 登录";
            broker = new MqttAsyncClient("ssl://" + host + ":8883", "rdm" + sid.substring(0,18), new MemoryPersistence());
            broker.setCallback(new MqttCallback() {
                public void connectionLost(Throwable reason) { submit(() -> finish(1006, "EMQX 连接中断")); }
                public void deliveryComplete(IMqttDeliveryToken ignored) {}
                public void messageArrived(String topic, MqttMessage message) {
                    if (!down.equals(topic) || message.isRetained() || message.getQos() != 1) return;
                    byte[] data = message.getPayload();
                    if (data.length > RelayFrames.CHUNK + 29 || queued.addAndGet(data.length) > MAX) {
                        finish(1009, "备用消息过大");
                        return;
                    }
                    submit(() -> { queued.addAndGet(-data.length); receive(data); });
                }
            });
            MqttConnectOptions options = new MqttConnectOptions();
            options.setMqttVersion(MqttConnectOptions.MQTT_VERSION_3_1_1);
            options.setCleanSession(true);
            options.setAutomaticReconnect(false);
            options.setHttpsHostnameVerificationEnabled(true);
            options.setConnectionTimeout(8);
            options.setKeepAliveInterval(30);
            options.setMaxInflight(32);
            options.setUserName("rovedock-mobile");
            options.setPassword(credentials.getString("password").toCharArray());
            broker.connect(options).waitForCompletion(10000);
            if (closed.get()) return;
            step = "EMQX 订阅";
            IMqttToken sub = broker.subscribe(down,1);
            sub.waitForCompletion(5000);
            if (sub.getGrantedQos()[0] != 1) throw new IOException();
            step = "电脑配对验证";
            publish(utf8("H:" + id + ":" + RelayFrames.proof(secret, "rd1:hello:" + sid + ":" + id)));
            lastReply = SystemClock.elapsedRealtime();
            worker.scheduleAtFixedRate(() -> submit(() -> {
                if (SystemClock.elapsedRealtime() - lastReply > 65000) finish(1006, "电脑未响应");
                else if (frames != null) send("{\"type\":\"ping\",\"id\":\"emqx-keepalive\"}");
            }), 25, 25, TimeUnit.SECONDS);
        });
    }

    private void publish(byte[] bytes) throws Exception {
        broker.publish(up, bytes, 1, false);
    }
    private void receive(byte[] bytes) throws Exception {
        if (frames == null) {
            String challenge = new String(bytes, StandardCharsets.US_ASCII);
            if (!challenge.matches("C:[a-f0-9]{32}:[a-f0-9]{64}")) return;
            String nonce = challenge.substring(2,34);
            if (!MessageDigest.isEqual(utf8(challenge.substring(35)),
                    utf8(RelayFrames.proof(secret, "rd1:challenge:" + sid + ":" + nonce)))) return;
            frames = new RelayFrames(secret, sid, nonce);
            publish(frames.seal(utf8(token), notificationsOnly ? 16 : 8));
            token = null;
            secret = null;
            step = "解密或传输";
            return;
        }
        if (bytes.length == 99 && bytes[0] == 'C' && bytes[1] == ':') return;
        byte[] data = frames.open(bytes);
        if (data == null) return;
        lastReply = SystemClock.elapsedRealtime();
        int flags = bytes[12];
        if (flags == 4) {
            finish(Integer.parseInt(new String(data, StandardCharsets.US_ASCII)), "电脑已关闭备用连接");
            return;
        }
        if (flags < 0 || flags > 3 || chunks.size() + data.length > MAX) throw new IOException();
        chunks.write(data);
        if ((flags & 1) != 0) return;
        byte[] body = chunks.toByteArray();
        chunks = new ByteArrayOutputStream();
        if ((flags & 2) != 0) {
            try (GZIPInputStream input = new GZIPInputStream(new ByteArrayInputStream(body))) {
                ByteArrayOutputStream plain = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int count;
                while ((count = input.read(buf)) != -1) {
                    if (plain.size() + count > MAX) throw new IOException();
                    plain.write(buf,0,count);
                }
                body = plain.toByteArray();
            }
        }
        listener.onMessage(this, new String(body, StandardCharsets.UTF_8));
    }

    @Override public boolean send(String text) {
        if (closed.get()) return false;
        byte[] bytes = utf8(text);
        if (bytes.length > 1000000 || queued.addAndGet(bytes.length) > MAX) {
            finish(1009,"备用消息过大");
            return false;
        }
        submit(() -> {
            queued.addAndGet(-bytes.length);
            if (frames == null) throw new IOException();
            for (int start=0; start<bytes.length && !closed.get(); start+=RelayFrames.CHUNK) {
                int end = Math.min(bytes.length,start+RelayFrames.CHUNK);
                publish(frames.seal(Arrays.copyOfRange(bytes,start,end), end < bytes.length ? 1 : 0));
            }
        });
        return true;
    }

    private void finish(int code, String reason) {
        if (!closed.compareAndSet(false,true)) return;
        worker.execute(() -> {
            if (broker == null) return;
            try {
                if (frames != null && broker.isConnected()) {
                    broker.publish(up, frames.seal(new byte[0],4),1,false).waitForCompletion(1000);
                }
            } catch (Exception ignored) {}
            try { broker.disconnectForcibly(0,500,false); } catch (Exception ignored) {}
            try { broker.close(true); } catch (Exception ignored) {}
        });
        worker.shutdown();
        if (code == 4403) listener.onClosing(this, code, reason);
        listener.onClosed(this, code, reason);
    }
    @Override public void cancel() { finish(1000,"已断开"); }
    @Override public boolean close(int code,String reason) { finish(code,"已断开"); return true; }
    @Override public boolean send(ByteString data) { return false; }
    @Override public long queueSize() { return queued.get(); }
    @Override public Request request() { return new Request.Builder().url("https://localhost/ws").build(); }
}
