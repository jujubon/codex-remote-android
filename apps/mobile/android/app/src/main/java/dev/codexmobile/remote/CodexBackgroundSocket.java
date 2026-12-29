package dev.codexmobile.remote;

import android.Manifest;
import android.app.Notification;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.net.URI;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

final class CodexBackgroundSocket {
    private static final String WIRE_PROTOCOL = "codex-mobile-v1";
    private static final String TOKEN_KEY = "codex.remote.pairing-token";
    private static final long COMPLETION_FALLBACK_DELAY_MS = 900L;
    private static final long COMPLETION_DEDUPE_MS = 2_500L;

    private final Context context;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final OkHttpClient client = new OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .pingInterval(20, TimeUnit.SECONDS)
            .build();
    private final OkHttpClient proofClient = client.newBuilder().callTimeout(5, TimeUnit.SECONDS).build();
    private final OkHttpClient savingClient = client.newBuilder().pingInterval(35, TimeUnit.SECONDS).build();
    private final Map<String, String> threadTitles = new ConcurrentHashMap<>();
    private final Map<String, String> desiredAttention = new ConcurrentHashMap<>();
    private final Map<String, String> notifiedAttention = new ConcurrentHashMap<>();
    private final Map<String, Runnable> attentionTimers = new ConcurrentHashMap<>();
    private final Map<String, String> threadStates = new ConcurrentHashMap<>();
    private final Map<String, String> threadParentIds = new ConcurrentHashMap<>();
    private final Map<String, Runnable> completionTimers = new ConcurrentHashMap<>();
    private final Map<String, Long> lastCompletionAt = new ConcurrentHashMap<>();
    private final CodexApprovalTracker approvalTracker = new CodexApprovalTracker();
    private final Set<String> notifiedApprovalIds = ConcurrentHashMap.newKeySet();
    private final Map<String, Runnable> approvalReminders = new ConcurrentHashMap<>();
    private final Set<String> remindedApprovals = ConcurrentHashMap.newKeySet();
    private final Set<String> knownThreadIds = ConcurrentHashMap.newKeySet();
    private final Map<String, String> notifiedQueue = new ConcurrentHashMap<>();
    private final CodexNotificationLedger notificationLedger;
    private final CodexCompletionCursor completionCursor;
    private final Map<String, String> recoveredApprovalEntries = new ConcurrentHashMap<>();
    private final Map<String, String> recoveredAttentionEntries = new ConcurrentHashMap<>();
    private final Map<String, String> recoveredNotificationEntries = new ConcurrentHashMap<>();

    private volatile WebSocket socket;
    private volatile boolean stopped = true;
    private volatile int reconnectAttempts;
    private volatile String serverUrl = "";
    private String backupUrl = "";
    private String emqxRevision = "";
    private String routing = "smart";
    private Call backupProof;
    private Runnable welcomeTimeout;
    private boolean welcomed;
    private volatile String credentialFingerprint = "";
    private String revokedFingerprint = "";
    private long socketEpoch;
    private boolean recoveredNotificationsPending;
    private boolean supportsCompletionReplay;
    private boolean completionReplayBlocked;
    private final Runnable retryCompletions = this::requestCompletionReplay;

    CodexBackgroundSocket(Context context) {
        this.context = context.getApplicationContext();
        notificationLedger = new CodexNotificationLedger(this.context);
        completionCursor = new CodexCompletionCursor(this.context);
        credentialFingerprint = notificationLedger.fingerprint();
        recoveredApprovalEntries.putAll(notificationLedger.approvals());
        recoveredAttentionEntries.putAll(notificationLedger.attentions());
        recoveredNotificationEntries.putAll(notificationLedger.notificationIds());
        knownThreadIds.addAll(recoveredApprovalEntries.values());
        knownThreadIds.addAll(recoveredAttentionEntries.keySet());
        knownThreadIds.addAll(recoveredNotificationEntries.values());
        recoveredNotificationsPending = !recoveredApprovalEntries.isEmpty()
                || !recoveredAttentionEntries.isEmpty()
                || !recoveredNotificationEntries.isEmpty();
    }

    synchronized String connectionState() {
        if (stopped && !revokedFingerprint.isEmpty()) return "revoked";
        if (stopped || serverUrl.isEmpty()) return "stopped";
        if (socket != null && welcomed) return "connected";
        return reconnectAttempts > 0 || backupProof != null ? "retrying" : "connecting";
    }

    // A background notification can start before the WebView migrates the saved preference.
    static String routeMode(String value) {
        return "normal".equals(value) || "fast".equals(value) || "save".equals(value) ? value : "smart";
    }

    synchronized void start(String nextServerUrl) {
        String normalized = nextServerUrl == null ? "" : nextServerUrl.trim();
        String nextBackup = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE)
                .getString("codex.remote.backup-url", "");
        if (nextBackup == null) nextBackup = "";
        String nextFingerprint = credentialFingerprint(normalized);
        if (!nextFingerprint.isEmpty() && nextFingerprint.equals(revokedFingerprint)) return;
        boolean restoredSession = serverUrl.isEmpty()
                && !credentialFingerprint.isEmpty()
                && nextFingerprint.equals(credentialFingerprint);
        boolean changed = !restoredSession
                && (!normalized.equals(serverUrl) || !nextFingerprint.equals(credentialFingerprint));
        String nextRevision = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE)
                .getString("codex.remote.emqx-revision", "");
        if (nextRevision == null) nextRevision = "";
        String mode = nextRevision.isEmpty() ? "smart" : routeMode(context
                .getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).getString("codex.remote.routing", "smart"));
        if (changed || !nextBackup.equals(backupUrl) || !nextRevision.equals(emqxRevision) || !routing.equals(mode)) {
            routing = mode;
            emqxRevision = nextRevision;
            handler.removeCallbacks(reconnectRunnable);
            clearWelcomeTimeout();
            reconnectAttempts = 0;
            socketEpoch += 1;
            cancelBackupProof();
            if (changed) clearSessionState();
            WebSocket active = socket;
            socket = null;
            if (active != null) active.cancel();
        }
        serverUrl = normalized;
        backupUrl = nextBackup;
        credentialFingerprint = nextFingerprint;
        notificationLedger.setFingerprint(nextFingerprint);
        stopped = false;
        if (socket == null && backupProof == null) {
            handler.removeCallbacks(reconnectRunnable);
            connect();
        }
    }

    synchronized void stop() {
        stopped = true;
        socketEpoch += 1;
        handler.removeCallbacksAndMessages(null);
        welcomeTimeout = null;
        cancelBackupProof();
        clearSessionState();
        WebSocket active = socket;
        socket = null;
        if (active != null) active.close(1000, "background service stopped");
        client.dispatcher().cancelAll();
        reconnectAttempts = 0;
        serverUrl = "";
        backupUrl = "";
        credentialFingerprint = "";
    }

    synchronized void networkChanged() {
        if (stopped) return;
        handler.removeCallbacks(reconnectRunnable);
        clearWelcomeTimeout();
        cancelBackupProof();
        reconnectAttempts = 0;
        socketEpoch++;
        WebSocket previous = socket;
        socket = null;
        if (previous != null) previous.cancel();
        connect();
    }

    private void clearSessionState() {
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        for (Map.Entry<String, String> entry : notifiedAttention.entrySet()) {
            manager.cancel(notificationId("attention:" + entry.getValue() + ":" + entry.getKey()));
        }
        for (String requestId : approvalTracker.requestIds()) {
            manager.cancel(notificationId("approval:" + requestId));
        }
        for (String persistedId : notificationLedger.notificationIds().keySet()) {
            try { manager.cancel(Integer.parseInt(persistedId)); } catch (NumberFormatException ignored) { }
        }
        for (Runnable timer : attentionTimers.values()) handler.removeCallbacks(timer);
        for (Runnable timer : completionTimers.values()) handler.removeCallbacks(timer);
        attentionTimers.clear();
        completionTimers.clear();
        threadStates.clear();
        lastCompletionAt.clear();
        notifiedQueue.clear();
        desiredAttention.clear();
        notifiedAttention.clear();
        notifiedApprovalIds.clear();
        for (Runnable timer : approvalReminders.values()) handler.removeCallbacks(timer);
        approvalReminders.clear();
        remindedApprovals.clear();
        approvalTracker.clear();
        knownThreadIds.clear();
        threadTitles.clear();
        recoveredApprovalEntries.clear();
        recoveredAttentionEntries.clear();
        recoveredNotificationEntries.clear();
        recoveredNotificationsPending = false;
        supportsCompletionReplay = false;
        completionReplayBlocked = false;
        handler.removeCallbacks(retryCompletions);
        notificationLedger.clear();
    }

    private String credentialFingerprint(String normalizedServerUrl) {
        if (normalizedServerUrl.isEmpty()) return "";
        try {
            String token = SecureTokenPlugin.readStoredValue(context, TOKEN_KEY);
            if (token == null || token.isEmpty()) return "";
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] value = (normalizedServerUrl + "\0" + token).getBytes(StandardCharsets.UTF_8);
            return Base64.encodeToString(digest.digest(value), Base64.NO_WRAP);
        } catch (Exception ignored) {
            return "";
        }
    }

    private synchronized void connect() {
        if (stopped || serverUrl.isEmpty() || socket != null || backupProof != null) return;
        if (BackgroundPacing.offline(context)) {
            scheduleReconnect();
            return;
        }
        try {
            String token = SecureTokenPlugin.readStoredValue(context, TOKEN_KEY);
            if (token == null || token.isEmpty()) {
                scheduleReconnect();
                return;
            }
            openSocket(serverUrl, token, false);
        } catch (Exception ignored) {
            scheduleReconnect();
        }
    }

    private void openSocket(String address, String token, boolean backup) throws Exception {
        String encoded = Base64.encodeToString(token.getBytes(StandardCharsets.UTF_8),
                Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        Request request = new Request.Builder().url(websocketUrl(address))
                .header("Sec-WebSocket-Protocol", WIRE_PROTOCOL + ", token." + encoded).build();
        long epoch = ++socketEpoch;
        // Re-arm only from the new connection's authoritative approval list.
        for (Runnable timer : approvalReminders.values()) handler.removeCallbacks(timer);
        approvalReminders.clear();
        welcomed = false;
        // Pick a cadence on open, without interrupting a healthy connection.
        OkHttpClient transport = BackgroundPacing.saving(context) ? savingClient : client;
        WebSocket active = transport.newWebSocket(request, new Listener(epoch, backup));
        socket = active;
        welcomeTimeout = () -> {
            synchronized (CodexBackgroundSocket.this) {
                if (!isCurrent(active, epoch) || welcomed) return;
                disconnected(active, epoch, backup);
                active.cancel();
            }
        };
        handler.postDelayed(welcomeTimeout, emqxRevision.isEmpty() && (backupUrl.isEmpty() || backup) ? 24_000 : 14_000);
    }

    private void clearWelcomeTimeout() {
        if (welcomeTimeout != null) handler.removeCallbacks(welcomeTimeout);
        welcomeTimeout = null;
    }

    private void cancelBackupProof() {
        if (backupProof != null) backupProof.cancel();
        backupProof = null;
    }

    private boolean tryBackup() {
        try {
            HttpUrl address = HttpUrl.parse(backupUrl);
            if (address == null || !address.isHttps() || !address.encodedPath().equals("/")
                    || address.query() != null || address.fragment() != null
                    || !address.username().isEmpty() || !address.password().isEmpty()) return false;
            String token = SecureTokenPlugin.readStoredValue(context, TOKEN_KEY);
            if (token == null || token.isEmpty()) return false;
            byte[] random = new byte[16];
            new SecureRandom().nextBytes(random);
            String nonce = LanDiscoveryPlugin.hex(random);
            boolean scoped = token.matches("cmrd1\\.[0-9a-f]{32}\\.[0-9a-f]{64}");
            String key = scoped ? LanDiscoveryPlugin.hex(MessageDigest.getInstance("SHA-256")
                    .digest(token.getBytes(StandardCharsets.UTF_8))) : token;
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String expected = LanDiscoveryPlugin.hex(mac.doFinal(("codex-remote-local-v1:" + nonce)
                    .getBytes(StandardCharsets.UTF_8)));
            HttpUrl.Builder url = address.newBuilder().encodedPath("/api/local-proof").addQueryParameter("nonce", nonce);
            if (scoped) url.addQueryParameter("device", token.substring(6, 38));
            backupProof = proofClient.newCall(new Request.Builder().url(url.build()).build());
            backupProof.enqueue(new Callback() {
                @Override public void onFailure(@NonNull Call request, @NonNull IOException error) {
                    finishBackupProof(request, address.toString(), token, false);
                }
                @Override public void onResponse(@NonNull Call request, @NonNull Response response) {
                    boolean verified = false;
                    try (Response result = response) {
                        if (result.isSuccessful() && result.body() != null) {
                            String proof = new JSONObject(result.peekBody(1024).string()).optString("proof");
                            verified = MessageDigest.isEqual(proof.getBytes(StandardCharsets.US_ASCII),
                                    expected.getBytes(StandardCharsets.US_ASCII));
                        }
                    } catch (IOException | JSONException ignored) { }
                    finishBackupProof(request, address.toString(), token, verified);
                }
            });
            return true;
        } catch (Exception ignored) { return false; }
    }

    private synchronized void finishBackupProof(Call request, String address, String token, boolean verified) {
        if (request != backupProof || stopped) return;
        backupProof = null;
        if (verified) {
            try {
                openSocket(address, token, true);
                return;
            } catch (Exception ignored) { }
        }
        if (!tryEmqx()) scheduleReconnect();
    }

    private boolean tryEmqx() {
        if ("normal".equals(routing) || emqxRevision.isEmpty() || stopped || socket != null) return false;
        long epoch = ++socketEpoch;
        EmqxSocket backup = new EmqxSocket(context, new Listener(epoch, true), true);
        socket = backup;
        welcomed = false;
        welcomeTimeout = () -> {
            synchronized (CodexBackgroundSocket.this) {
                if (isCurrent(backup,epoch) && !welcomed) backup.cancel();
            }
        };
        handler.postDelayed(welcomeTimeout, 20000);
        backup.start();
        return true;
    }

    private static String websocketUrl(String raw) throws Exception {
        String value = raw.matches("^[A-Za-z][A-Za-z0-9+.-]*://.*") ? raw : "http://" + raw;
        URI uri = new URI(value);
        String scheme = "https".equalsIgnoreCase(uri.getScheme()) || "wss".equalsIgnoreCase(uri.getScheme()) ? "wss" : "ws";
        return new URI(scheme, uri.getUserInfo(), uri.getHost(), uri.getPort(), "/ws", null, null).toString();
    }

    private synchronized void scheduleReconnect() {
        if (stopped || socket != null) return;
        reconnectAttempts += 1;
        boolean offline = BackgroundPacing.offline(context);
        long delay = BackgroundPacing.retryDelay(reconnectAttempts,
                !offline && reconnectAttempts > 5 && BackgroundPacing.saving(context), offline);
        handler.removeCallbacks(reconnectRunnable);
        handler.postDelayed(reconnectRunnable, delay);
    }

    private final Runnable reconnectRunnable = () -> {
        synchronized (CodexBackgroundSocket.this) {
            if (stopped || socket != null) return;
            connect();
        }
    };

    private synchronized boolean isCurrent(WebSocket webSocket, long epoch) {
        return !stopped && socketEpoch == epoch && socket == webSocket;
    }

    private synchronized void disconnected(WebSocket webSocket, long epoch, boolean backup) {
        if (!isCurrent(webSocket, epoch)) return;
        socket = null;
        clearWelcomeTimeout();
        if (!backup && !welcomed && tryBackup()) return;
        if (!welcomed && !(webSocket instanceof EmqxSocket) && tryEmqx()) return;
        scheduleReconnect();
    }

    private final class Listener extends WebSocketListener {
        private final long epoch;
        private final boolean backup;

        Listener(long epoch, boolean backup) {
            this.epoch = epoch;
            this.backup = backup;
        }

        @Override
        public void onMessage(@NonNull WebSocket webSocket, @NonNull String text) {
            try {
                Object payload = text.trim().startsWith("[") ? new JSONArray(text) : new JSONObject(text);
                synchronized (CodexBackgroundSocket.this) {
                    if (!isCurrent(webSocket, epoch)) return;
                    if (payload instanceof JSONArray) {
                        JSONArray messages = (JSONArray) payload;
                        for (int index = 0; index < messages.length(); index += 1) handle(messages.optJSONObject(index));
                    } else {
                        handle((JSONObject) payload);
                    }
                }
            } catch (JSONException ignored) {
                // A malformed non-protocol message must not terminate the foreground listener.
            }
        }

        @Override
        public void onClosing(@NonNull WebSocket webSocket, int code, @NonNull String reason) {
            synchronized (CodexBackgroundSocket.this) {
                if (code == 4403 && isCurrent(webSocket, epoch)) {
                    revokedFingerprint = credentialFingerprint;
                    stop();
                }
            }
            webSocket.close(code, null);
        }

        @Override
        public void onClosed(@NonNull WebSocket webSocket, int code, @NonNull String reason) {
            disconnected(webSocket, epoch, backup);
        }

        @Override
        public void onFailure(@NonNull WebSocket webSocket, @NonNull Throwable error, Response response) {
            disconnected(webSocket, epoch, backup);
        }
    }

    private void handle(JSONObject message) {
        if (message == null) return;
        String type = message.optString("type", "");
        switch (type) {
            case "welcome":
                welcomed = true;
                clearWelcomeTimeout();
                reconnectAttempts = 0;
                handler.removeCallbacks(reconnectRunnable);
                WebSocket active = socket;
                supportsCompletionReplay = message.optBoolean("completionReplay");
                completionReplayBlocked = false;
                if (active != null) {
                    active.send("{\"type\":\"threads.list\",\"requestId\":\"android-background-welcome\"}");
                    active.send("{\"type\":\"prompt.queue.list\",\"requestId\":\"android-background-queue\"}");
                    requestCompletionReplay();
                }
                break;
            case "completion.events":
                handleCompletionReplay(message);
                break;
            case "threads":
            case "threads.snapshot":
                handleFullThreads(message.optJSONArray("threads"));
                break;
            case "threads.delta":
                handleRemoved(message.optJSONArray("removedIds"));
                handleThreads(message.optJSONArray("upserts"));
                break;
            case "thread":
                handleThread(message.optJSONObject("thread"));
                break;
            case "approval":
                handleApproval(message.optJSONObject("approval"));
                break;
            case "approvals.snapshot":
                handleApprovalSnapshot(message.optJSONArray("approvals"));
                break;
            case "approval.resolved":
                handleApprovalResolved(approvalKey(message.opt("approvalRequestId")));
                break;
            case "prompt.queue":
                handleQueue("", message.optJSONArray("items"));
                break;
            case "prompt.queue.updated":
                handleQueue(message.optString("threadId", ""), message.optJSONArray("items"));
                break;
            case "turn.completed":
                handleTurnCompleted(message.optString("threadId", ""), message.optJSONObject("turn"));
                break;
            case "event":
                handleEvent(message.optString("method", ""), message.optJSONObject("params"));
                break;
            default:
                break;
        }
    }

    private synchronized void handleQueue(String scope, JSONArray items) {
        if (items == null) return;
        Set<String> pending = new HashSet<>();
        for (int index = 0; index < items.length(); index++) {
            JSONObject item = items.optJSONObject(index);
            if (item == null) continue;
            String itemId = item.optString("id", "");
            String threadId = item.optString("threadId", "");
            if (itemId.isEmpty() || threadId.isEmpty()) continue;
            String title;
            switch (item.optString("status", "")) {
                case "failed": title = "Codex 队列投递失败"; break;
                case "uncertain": title = "Codex 队列结果待确认"; break;
                case "paused": title = "Codex 队列已暂停"; break;
                default: continue;
            }
            pending.add(itemId);
            if (notifiedQueue.containsKey(itemId)) continue;
            int id = notificationId("queue:" + itemId);
            recoveredNotificationEntries.remove(String.valueOf(id));
            if (!notificationLedger.claimNotification(id, threadId) ||
                    post(id, CodexNotificationChannels.APPROVALS, "approval", threadId, "openQueue:" + itemId,
                            title, threadTitles.getOrDefault(threadId, "打开任务查看队列"))) {
                notifiedQueue.put(itemId, threadId);
            } else notificationLedger.removeNotification(id);
        }
        for (Map.Entry<String, String> entry : notifiedQueue.entrySet()) {
            if ((!scope.isEmpty() && !scope.equals(entry.getValue())) || pending.contains(entry.getKey())) continue;
            int id = notificationId("queue:" + entry.getKey());
            NotificationManagerCompat.from(context).cancel(id);
            notificationLedger.removeNotification(id);
            notifiedQueue.remove(entry.getKey());
        }
    }

    private void handleFullThreads(JSONArray threads) {
        if (threads == null) return;
        clearRecoveredNotificationsBeforeSnapshot();
        Set<String> nextIds = new HashSet<>();
        for (int index = 0; index < threads.length(); index += 1) {
            JSONObject thread = threads.optJSONObject(index);
            String threadId = firstString(thread, "id", "threadId");
            if (!threadId.isEmpty()) nextIds.add(threadId);
            handleThread(thread);
        }
        for (String previousId : new HashSet<>(knownThreadIds)) {
            if (!nextIds.contains(previousId)) clearThreadState(previousId);
        }
        knownThreadIds.clear();
        knownThreadIds.addAll(nextIds);
    }

    private synchronized void clearRecoveredNotificationsBeforeSnapshot() {
        if (!recoveredNotificationsPending) return;
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        for (String requestId : new HashSet<>(recoveredApprovalEntries.keySet())) {
            int id = notificationId("approval:" + requestId);
            manager.cancel(id);
            notificationLedger.removeApproval(requestId);
            notificationLedger.removeNotification(id);
        }
        for (Map.Entry<String, String> entry : new HashSet<>(recoveredAttentionEntries.entrySet())) {
            int id = notificationId("attention:" + entry.getValue() + ":" + entry.getKey());
            manager.cancel(id);
            notificationLedger.removeAttention(entry.getKey());
            notificationLedger.removeNotification(id);
        }
        for (String persistedId : new HashSet<>(recoveredNotificationEntries.keySet())) {
            try {
                int id = Integer.parseInt(persistedId);
                manager.cancel(id);
                notificationLedger.removeNotification(id);
            } catch (NumberFormatException ignored) { }
        }
        recoveredApprovalEntries.clear();
        recoveredAttentionEntries.clear();
        recoveredNotificationEntries.clear();
        recoveredNotificationsPending = false;
    }

    private synchronized void markRecoveredApprovalCurrent(String requestId) {
        if (recoveredApprovalEntries.remove(requestId) == null) return;
        int id = notificationId("approval:" + requestId);
        recoveredNotificationEntries.remove(String.valueOf(id));
        NotificationManagerCompat.from(context).cancel(id);
        notificationLedger.removeApproval(requestId);
        notificationLedger.removeNotification(id);
    }

    private synchronized void markRecoveredAttentionCurrent(String threadId) {
        String recoveredState = recoveredAttentionEntries.remove(threadId);
        if (recoveredState == null) return;
        int id = notificationId("attention:" + recoveredState + ":" + threadId);
        recoveredNotificationEntries.remove(String.valueOf(id));
        NotificationManagerCompat.from(context).cancel(id);
        notificationLedger.removeAttention(threadId);
        notificationLedger.removeNotification(id);
    }

    private void handleThreads(JSONArray threads) {
        if (threads == null) return;
        for (int index = 0; index < threads.length(); index += 1) handleThread(threads.optJSONObject(index));
    }

    private void handleRemoved(JSONArray removedIds) {
        if (removedIds == null) return;
        for (int index = 0; index < removedIds.length(); index += 1) clearThreadState(removedIds.optString(index, ""));
    }

    private void handleThread(JSONObject thread) {
        if (thread == null) return;
        String threadId = firstString(thread, "id", "threadId");
        if (threadId.isEmpty()) return;
        knownThreadIds.add(threadId);
        String title = firstString(thread, "name", "title", "preview");
        if (!title.isEmpty()) threadTitles.put(threadId, title);
        String parentThreadId = firstString(thread, "parentThreadId", "parent_thread_id");
        if (parentThreadId.isEmpty()) threadParentIds.remove(threadId);
        else threadParentIds.put(threadId, parentThreadId);
        Object rawStatus = thread.opt("threadRuntimeStatus");
        if (rawStatus == null || rawStatus == JSONObject.NULL) rawStatus = thread.opt("status");
        String state = stateFromStatus(rawStatus);
        observeThreadState(threadId, state);
    }

    private void handleEvent(String method, JSONObject params) {
        if (params == null) return;
        if ("mail/changed".equals(method)) {
            CampusMailNotifications.publish(context, params.optJSONArray("alerts"), params.optJSONArray("newAlerts"));
            return;
        }
        String threadId = firstString(params, "threadId", "conversationId");
        if ("thread/status/changed".equals(method)) {
            observeThreadState(threadId, stateFromStatus(params.opt("status")));
        } else if ("turn/completed".equals(method)) {
            handleTurnCompleted(threadId, params.optJSONObject("turn"));
        } else if ("error".equals(method) && params.optBoolean("quotaLimited")) {
            observeThreadState(threadId, "quota_limited");
        } else if (("thread/started".equals(method) || "desktop/threadSnapshot".equals(method)) && params.optJSONObject("thread") != null) {
            handleThread(params.optJSONObject("thread"));
        }
    }

    private void cancelApprovalReminder(String requestId) {
        Runnable timer = approvalReminders.remove(requestId);
        if (timer != null) handler.removeCallbacks(timer);
        remindedApprovals.remove(requestId);
    }

    private void scheduleApprovalReminder(String requestId, String threadId, boolean input) {
        if (approvalReminders.containsKey(requestId) || remindedApprovals.contains(requestId)) return;
        Runnable timer = new Runnable() {
            @Override public void run() {
                synchronized (CodexBackgroundSocket.this) {
                    if (!approvalReminders.remove(requestId, this) || stopped || socket == null || !welcomed
                            || !approvalTracker.requestIds().contains(requestId)) return;
                    // Reuse the existing notification, its deep link and the user's channel preferences.
                    if (post(notificationId("approval:" + requestId),
                            input ? CodexNotificationChannels.INPUTS : CodexNotificationChannels.APPROVALS,
                            "approval", threadId, (input ? "openInput:" : "openApproval:") + requestId,
                            input ? "仍在等待你的回答" : "仍有操作等你确认",
                            "任务已等待至少 5 分钟，点此回到原对话。")) remindedApprovals.add(requestId);
                }
            }
        };
        approvalReminders.put(requestId, timer);
        handler.postDelayed(timer, 5 * 60_000L);
    }

    // Must agree with approvalKey() in lib/attention.ts, including numeric strings.
    static String approvalKey(Object id) {
        String value = String.valueOf(id);
        if (id instanceof String && !value.isEmpty() && "~+-0123456789".indexOf(value.charAt(0)) >= 0) {
            return "~" + value;
        }
        return value;
    }

    private synchronized void handleApproval(JSONObject approval) {
        if (approval == null) return;
        String requestId = approvalKey(approval.opt("requestId"));
        if (requestId.isEmpty() || "null".equals(requestId)) return;
        markRecoveredApprovalCurrent(requestId);
        String threadId = approval.optString("threadId", "global");
        approvalTracker.add(requestId, threadId);
        scheduleApprovalReminder(requestId, threadId, "item/tool/requestUserInput".equals(approval.optString("method")));
        if (notifiedApprovalIds.contains(requestId)) notificationLedger.putApproval(requestId, threadId);
        cancelAttentionTimer(threadId);
        desiredAttention.put(threadId, "approval");
        String coarse = notifiedAttention.remove(threadId);
        if (coarse != null) cancelAttentionNotification(threadId, coarse);
        if (notifiedApprovalIds.contains(requestId)) return;

        String method = approval.optString("method", "");
        String title = method.equals("item/tool/requestUserInput") ? "Codex 等你回答" : method.contains("mcpServer/elicitation") ? "Codex 等待 Computer Use 确认"
                : method.contains("fileChange") ? "Codex 等待文件修改确认"
                : method.contains("permissions") ? "Codex 请求额外权限" : "Codex 等待命令确认";
        String text = firstString(approval, "command", "reason", "detail", "title");
        if (text.isEmpty()) text = "打开 App 查看详情并确认。";
        int id = notificationId("approval:" + requestId);
        if (!notificationLedger.claimNotification(id, threadId)) {
            notifiedApprovalIds.add(requestId);
            notificationLedger.putApproval(requestId, threadId);
            return;
        }
        boolean isInput = method.equals("item/tool/requestUserInput");
        if (post(id, isInput ? CodexNotificationChannels.INPUTS : CodexNotificationChannels.APPROVALS,
                "approval", threadId, (isInput ? "openInput:" : "openApproval:") + requestId, title, text)) {
            notifiedApprovalIds.add(requestId);
            notificationLedger.putApproval(requestId, threadId);
        } else {
            notificationLedger.removeNotification(id);
        }
    }

    private synchronized void handleApprovalSnapshot(JSONArray approvals) {
        Set<String> activeIds = new HashSet<>();
        if (approvals != null) {
            for (int index = 0; index < approvals.length(); index += 1) {
                JSONObject approval = approvals.optJSONObject(index);
                if (approval == null) continue;
                String requestId = approvalKey(approval.opt("requestId"));
                if (requestId.isEmpty() || "null".equals(requestId)) continue;
                activeIds.add(requestId);
                handleApproval(approval);
            }
        }
        for (String requestId : approvalTracker.requestIds()) {
            if (!activeIds.contains(requestId)) handleApprovalResolved(requestId);
        }
    }

    private synchronized void handleApprovalResolved(String requestId) {
        cancelApprovalReminder(requestId);
        recoveredApprovalEntries.remove(requestId);
        int id = notificationId("approval:" + requestId);
        recoveredNotificationEntries.remove(String.valueOf(id));
        NotificationManagerCompat.from(context).cancel(id);
        notifiedApprovalIds.remove(requestId);
        notificationLedger.removeApproval(requestId);
        notificationLedger.removeNotification(id);
        String threadId = approvalTracker.remove(requestId);
        if (threadId == null) return;
        if (!approvalTracker.hasThread(threadId)) clearCoarseAttention(threadId);
        else desiredAttention.put(threadId, "approval");
    }

    private synchronized void handleTurnCompleted(String threadId, JSONObject turn) {
        if (threadId == null || threadId.isEmpty()) return;
        cancelCompletionFallback(threadId);
        String status = turn == null ? "completed" : turn.optString("status", "completed").toLowerCase(Locale.ROOT);
        boolean quota = turn != null && turn.optBoolean("quotaLimited");
        threadStates.put(threadId, quota ? "quota_limited" : status.contains("fail") ? "error" : "idle");
        if (threadParentIds.containsKey(threadId)) {
            clearPendingAttention(threadId);
            return;
        }
        long now = android.os.SystemClock.elapsedRealtime();
        Long previousCompletion = lastCompletionAt.get(threadId);
        if (previousCompletion != null && now - previousCompletion < COMPLETION_DEDUPE_MS) return;
        lastCompletionAt.put(threadId, now);
        clearPendingAttention(threadId);
        String title = quota ? "Codex 额度达到上限" : status.contains("fail") ? "Codex 执行失败"
                : status.contains("interrupt") ? "Codex 已中断" : "Codex 已完成";
        String eventId = turn == null ? "latest" : firstString(turn, "id", "turnId", "completedAt", "startedAt");
        if (eventId.isEmpty()) eventId = "latest";
        String threadTitle = threadTitles.getOrDefault(threadId, "Codex 任务");
        postCompletion(threadId, eventId, title, threadTitle, quota || status.contains("fail"),
                quota ? "quota" : status.contains("fail") ? "failed" : status.contains("interrupt") ? "interrupted" : "completed");
    }

    private synchronized void requestCompletionReplay() {
        WebSocket active = socket;
        if (supportsCompletionReplay && active != null && !credentialFingerprint.isEmpty()) {
            active.send(completionCursor.resume(credentialFingerprint).toString());
        }
    }

    private synchronized void handleCompletionReplay(JSONObject message) {
        if (!supportsCompletionReplay || credentialFingerprint.isEmpty()) return;
        if (completionReplayBlocked && !message.optBoolean("replay")) return;
        JSONArray events = message.optJSONArray("events");
        String generation = message.optString("generation", "");
        if (events == null || generation.isEmpty()) return;
        completionReplayBlocked = false;
        handler.removeCallbacks(retryCompletions);
        long previous = completionCursor.acknowledged(credentialFingerprint, generation);
        for (int index = 0; index < events.length(); index++) {
            JSONObject event = events.optJSONObject(index);
            if (event == null) continue;
            long sequence = event.optLong("sequence", 0);
            if (sequence <= previous) continue;
            String threadId = event.optString("threadId", "");
            String turnId = event.optString("turnId", "");
            String status = event.optString("status", "");
            if (threadId.isEmpty() || turnId.isEmpty()) continue;
            cancelCompletionFallback(threadId);
            String title;
            switch (status) {
                case "quota_limited": title = "Codex 额度达到上限"; break;
                case "failed": title = "Codex 执行失败"; break;
                case "interrupted": title = "Codex 已中断"; break;
                case "completed": title = "Codex 已完成"; break;
                default: continue;
            }
            if (!postCompletion(threadId, turnId, title, threadTitles.getOrDefault(threadId, "打开对话查看结果"),
                    "failed".equals(status) || "quota_limited".equals(status), "quota_limited".equals(status) ? "quota" : status)
                    || !completionCursor.acknowledge(credentialFingerprint, generation, sequence)) {
                completionReplayBlocked = true;
                handler.postDelayed(retryCompletions, 30_000L);
                return;
            }
            previous = sequence;
        }
    }

    private boolean postCompletion(String threadId, String eventId, String title, String text, boolean needsAttention, String eventKind) {
        int id = notificationId("turn:" + threadId + ":" + eventId);
        if (!ThreadNotificationCenter.record(context, credentialFingerprint, threadId, id, eventKind)) return true;
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        if (!manager.areNotificationsEnabled()) return false;
        String channel = CodexNotificationChannels.taskChannel(needsAttention);
        if (!notificationLedger.claimCompletion(id)) return true;
        if (post(id, channel, "completion", threadId, "openThread", title, text, "completed".equals(eventKind))) return true;
        notificationLedger.releaseCompletion(id);
        return false;
    }

    private synchronized void observeThreadState(String threadId, String state) {
        if (threadId == null || threadId.isEmpty() || "unknown".equals(state)) return;
        String previous = threadStates.put(threadId, state);
        updateAttention(threadId, state);
        if (isActiveState(state)) {
            cancelCompletionFallback(threadId);
            return;
        }
        if (isActiveState(previous) && isTerminalState(state)) scheduleCompletionFallback(threadId, state);
    }

    private synchronized void scheduleCompletionFallback(String threadId, String state) {
        cancelCompletionFallback(threadId);
        if (supportsCompletionReplay && !threadId.startsWith("antigravity:")) return;
        if (threadParentIds.containsKey(threadId)) return;
        Runnable fallback = () -> {
            synchronized (CodexBackgroundSocket.this) {
                completionTimers.remove(threadId);
                if (!state.equals(threadStates.get(threadId)) || !isTerminalState(state)) return;
                JSONObject syntheticTurn = new JSONObject();
                try {
                    syntheticTurn.put("id", "status-" + System.currentTimeMillis());
                    syntheticTurn.put("status", "error".equals(state) ? "failed" : "completed");
                    if ("quota_limited".equals(state)) syntheticTurn.put("quotaLimited", true);
                } catch (JSONException ignored) { }
                handleTurnCompleted(threadId, syntheticTurn);
            }
        };
        completionTimers.put(threadId, fallback);
        handler.postDelayed(fallback, COMPLETION_FALLBACK_DELAY_MS);
    }

    private synchronized void cancelCompletionFallback(String threadId) {
        Runnable fallback = completionTimers.remove(threadId);
        if (fallback != null) handler.removeCallbacks(fallback);
    }

    private static boolean isActiveState(String state) {
        return "running".equals(state) || "approval".equals(state) || "input".equals(state);
    }

    private static boolean isTerminalState(String state) {
        return "idle".equals(state) || "error".equals(state) || "quota_limited".equals(state);
    }

    private synchronized void updateAttention(String threadId, String state) {
        if (threadId == null || threadId.isEmpty()) return;
        if ("approval".equals(state) || "input".equals(state)) markRecoveredAttentionCurrent(threadId);
        if (!"approval".equals(state) && !"input".equals(state)) {
            clearPendingAttention(threadId);
            return;
        }
        if ("input".equals(state)) clearApprovalsForThread(threadId);
        String previous = desiredAttention.put(threadId, state);
        if ("approval".equals(state) && approvalTracker.hasThread(threadId)) {
            cancelAttentionTimer(threadId);
            return;
        }
        if (state.equals(previous) && (attentionTimers.containsKey(threadId) || state.equals(notifiedAttention.get(threadId)))) return;
        cancelAttentionTimer(threadId);
        String notified = notifiedAttention.get(threadId);
        if (notified != null && !notified.equals(state)) {
            cancelAttentionNotification(threadId, notified);
            notifiedAttention.remove(threadId);
        }
        Runnable show = () -> {
            synchronized (CodexBackgroundSocket.this) {
                attentionTimers.remove(threadId);
                if (!state.equals(desiredAttention.get(threadId))) return;
                if ("approval".equals(state) && approvalTracker.hasThread(threadId)) return;
                String title = "input".equals(state) ? "Codex 等待你的输入" : "Codex 等待审批";
                String text = threadTitles.getOrDefault(threadId, "Codex 任务") + " · 打开 App 继续处理。";
                if (post(notificationId("attention:" + state + ":" + threadId),
                        "input".equals(state) ? CodexNotificationChannels.INPUTS : CodexNotificationChannels.APPROVALS,
                        "approval", threadId, "input".equals(state) ? "openInput" : "openApproval", title, text)) {
                    notifiedAttention.put(threadId, state);
                    notificationLedger.putAttention(threadId, state);
                }
            }
        };
        attentionTimers.put(threadId, show);
        handler.postDelayed(show, "approval".equals(state) ? 2_000L : 250L);
    }

    private synchronized void clearPendingAttention(String threadId) {
        clearCoarseAttention(threadId);
        clearApprovalsForThread(threadId);
        cancelPersistedNotificationsForThread(threadId);
    }

    private synchronized void clearCoarseAttention(String threadId) {
        if (threadId == null || threadId.isEmpty()) return;
        cancelAttentionTimer(threadId);
        desiredAttention.remove(threadId);
        notifiedAttention.remove(threadId);
        // Both deterministic IDs are safe to cancel. This also removes notifications
        // restored from the durable ledger after a process restart.
        cancelAttentionNotification(threadId, "approval");
        cancelAttentionNotification(threadId, "input");
        notificationLedger.removeAttention(threadId);
    }

    private synchronized void clearApprovalsForThread(String threadId) {
        Set<String> requestIds = approvalTracker.removeThread(threadId);
        if (requestIds.isEmpty()) return;
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        for (String requestId : requestIds) {
            cancelApprovalReminder(requestId);
            notifiedApprovalIds.remove(requestId);
            notificationLedger.removeApproval(requestId);
            int id = notificationId("approval:" + requestId);
            notificationLedger.removeNotification(id);
            manager.cancel(id);
        }
    }

    private synchronized void clearThreadState(String threadId) {
        if (threadId == null || threadId.isEmpty()) return;
        clearPendingAttention(threadId);
        knownThreadIds.remove(threadId);
        threadTitles.remove(threadId);
        threadParentIds.remove(threadId);
        threadStates.remove(threadId);
        lastCompletionAt.remove(threadId);
        cancelCompletionFallback(threadId);
    }

    private void cancelPersistedNotificationsForThread(String threadId) {
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        for (Map.Entry<String, String> entry : notificationLedger.notificationIds().entrySet()) {
            if (!threadId.equals(entry.getValue())) continue;
            try {
                int id = Integer.parseInt(entry.getKey());
                manager.cancel(id);
                notificationLedger.removeNotification(id);
            } catch (NumberFormatException ignored) { }
        }
    }

    private void cancelAttentionTimer(String threadId) {
        Runnable timer = attentionTimers.remove(threadId);
        if (timer != null) handler.removeCallbacks(timer);
    }

    private void cancelAttentionNotification(String threadId, String state) {
        int id = notificationId("attention:" + state + ":" + threadId);
        NotificationManagerCompat.from(context).cancel(id);
        notificationLedger.removeAttention(threadId);
        notificationLedger.removeNotification(id);
    }

    private boolean post(int id, String channel, String kind, String threadId, String action, String title, String text) {
        return post(id, channel, kind, threadId, action, title, text, false);
    }

    private boolean post(int id, String channel, String kind, String threadId, String action, String title, String text, boolean completed) {
        if ("approval".equals(kind)) {
            String type = action.startsWith("openQueue") ? "queue"
                    : CodexNotificationChannels.INPUTS.equals(channel) ? "input" : "approval";
            if (!ThreadNotificationCenter.record(context, credentialFingerprint, threadId, id, type)) return true;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        CodexNotificationChannels.ensureCreated(context);
        boolean alert = CodexNotificationChannels.alertsByDefault(channel);
        Intent activityIntent = new Intent(context, MainActivity.class)
                .setAction(Intent.ACTION_MAIN)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        NotificationActionStore.decorate(activityIntent, threadId, action, kind);
        PendingIntent contentIntent = PendingIntent.getActivity(
                context,
                CodexBackgroundService.requestCode(kind, threadId, action),
                activityIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channel)
                .setSmallIcon(R.drawable.ic_codex_notification)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setContentIntent(contentIntent)
                .setAutoCancel(true)
                .setPriority(alert ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_EVENT)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOnlyAlertOnce(false)
                .setGroup("codex-thread-" + threadId);
        if (alert && Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE);
        }
        try {
            ResultNotice.show(NotificationManagerCompat.from(context), builder, id, ResultNotice.tag(threadId, completed, channel));
            CodexNotificationChannels.playVendorAlertFallback(context, channel);
            if ("approval".equals(kind)) notificationLedger.putNotification(id, threadId);
            return true;
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private static String stateFromStatus(Object raw) {
        if (raw instanceof JSONObject) {
            JSONObject status = (JSONObject) raw;
            JSONArray flags = status.optJSONArray("activeFlags");
            if (flags != null) {
                for (int index = 0; index < flags.length(); index += 1) {
                    String flag = flags.optString(index, "");
                    if ("waitingOnApproval".equals(flag)) return "approval";
                    if ("waitingOnUserInput".equals(flag)) return "input";
                }
            }
            raw = status.opt("type");
            if (raw == null || raw == JSONObject.NULL) raw = status.opt("status");
        }
        String text = raw == null ? "" : String.valueOf(raw).toLowerCase(Locale.ROOT);
        if (text.contains("waitingonapproval") || text.contains("waiting_approval")) return "approval";
        if (text.contains("waitingonuserinput") || text.contains("waiting_input")) return "input";
        if (text.equals("quotalimited")) return "quota_limited";
        if (text.contains("progress") || text.contains("running") || text.contains("active")) return "running";
        if (text.contains("error") || text.contains("fail")) return "error";
        if (text.contains("idle") || text.contains("complete")) return "idle";
        return "unknown";
    }

    private static String firstString(JSONObject object, String... keys) {
        if (object == null) return "";
        for (String key : keys) {
            Object value = object.opt(key);
            if (value != null && value != JSONObject.NULL) {
                String text = String.valueOf(value).trim();
                if (!text.isEmpty()) return text;
            }
        }
        return "";
    }

    static int notificationId(String key) {
        int hash = key.hashCode();
        if (hash == Integer.MIN_VALUE) return 1;
        hash = Math.abs(hash);
        return hash == 0 ? 1 : hash;
    }
}
