package dev.codexmobile.remote;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.Resources;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.util.Size;
import android.view.WindowManager;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.IntentCompat;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

public class CrossNetworkReaderService extends Service {
    static final String CHANNEL = "codex_reader_capture";
    private static final int NOTIFICATION_ID = 9274;
    private static final String STOP = "dev.codexmobile.remote.STOP_READER";
    private static final int MAX_FRAME_BYTES = 160 * 1024;
    private static final int FRAME_INTERVAL = 380;
    private static final MediaType JPEG = MediaType.get("image/jpeg");
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false).callTimeout(4, TimeUnit.SECONDS).build();
    private static final OkHttpClient CONTROL_HTTP = HTTP.newBuilder().callTimeout(12, TimeUnit.SECONDS).build();
    private static final RequestBody EMPTY = RequestBody.create(new byte[0], null);
    private static volatile String currentState = "idle";
    private static volatile String currentDetail = "";

    static boolean active() { return !"idle".equals(currentState); }
    static String state() { return currentState; }
    static String detail() { return currentDetail; }

    private final Handler main = new Handler(Looper.getMainLooper());
    private HandlerThread thread;
    private Handler worker;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader capture;
    private Bitmap workspace;
    private HttpUrl address;
    private String token;
    private String session;
    private String target;
    private ReaderFrameBuffer frames;
    private int density;
    private long waitingForFrameSince;
    private boolean awaitingNewFrame;
    private boolean retriedCaptureSurface;
    private boolean detailedControls;
    private volatile boolean stopping;
    private volatile Call inFlight;
    private Call controlCall;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (thread != null) return START_NOT_STICKY;

        Intent consent = IntentCompat.getParcelableExtra(intent, "consent", Intent.class);
        String endpoint = intent.getStringExtra("address");
        target = intent.getStringExtra("target");
        address = endpoint == null ? null : HttpUrl.parse(endpoint);
        if (consent == null || address == null || !address.isHttps()) {
            currentDetail = "请重新授权后开始投屏。";
            stopSelf();
            return START_NOT_STICKY;
        }

        currentDetail = "";
        currentState = "connecting";
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(),
                    Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION : 0);
            projection = getSystemService(MediaProjectionManager.class).getMediaProjection(Activity.RESULT_OK, consent);
            thread = new HandlerThread("codex-screen-share");
            thread.start();
            worker = new Handler(thread.getLooper());
            Size bounds = screenSize();
            density = Resources.getSystem().getDisplayMetrics().densityDpi;
            worker.post(() -> begin(bounds));
        } catch (RuntimeException error) {
            finish("Android 无法启动屏幕共享，请重新授权。");
        }
        return START_NOT_STICKY;
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT >= 26) {
            context.getSystemService(NotificationManager.class).createNotificationChannel(
                    new NotificationChannel(CHANNEL, "跨网投屏", NotificationManager.IMPORTANCE_LOW));
        }
    }

    private Notification notification() {
        ensureChannel(this);
        PendingIntent stop = PendingIntent.getService(this, NOTIFICATION_ID,
                new Intent(this, CrossNetworkReaderService.class).setAction(STOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_codex_notification)
                .setContentTitle("正在共享屏幕到电脑")
                .setContentText(target == null ? "可在这里结束跨网投屏。" : "电脑可在所选阅读 App 内滑动翻页。")
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .addAction(0, "停止投屏", stop)
                .build();
    }

    @SuppressWarnings("deprecation")
    private Size screenSize() {
        WindowManager window = getSystemService(WindowManager.class);
        if (Build.VERSION.SDK_INT >= 30) {
            var bounds = window.getMaximumWindowMetrics().getBounds();
            return new Size(bounds.width(), bounds.height());
        }
        DisplayMetrics metrics = new DisplayMetrics();
        window.getDefaultDisplay().getRealMetrics(metrics);
        return new Size(metrics.widthPixels, metrics.heightPixels);
    }

    private final MediaProjection.Callback callback = new MediaProjection.Callback() {
        @Override public void onStop() { finish("屏幕共享已结束。"); }

        @Override public void onCapturedContentResize(int width, int height) {
            worker.post(() -> {
                if (stopping || display == null) return;
                try { resize(width, height); }
                catch (RuntimeException error) { finish("屏幕尺寸变化后无法继续投屏，请重新开始。"); }
            });
        }
    };

    private void begin(Size bounds) {
        if (stopping) return;
        try {
            token = SecureTokenPlugin.readStoredValue(this, "codex.remote.pairing-token");
            if (token == null || token.isBlank()) throw new SessionEnded("请先在「" + getString(R.string.app_name) + "」中配对电脑。");
            try (Response result = execute("start", EMPTY)) {
                if (result.code() == 404) throw new SessionEnded("请更新 Windows 配套服务到 0.9.3。");
                if (result.code() == 401) throw new SessionEnded("配对令牌失效，请检查连接设置。");
                if (!result.isSuccessful()) throw new SessionEnded(replyError(result));
                JSONObject reply = new JSONObject(result.peekBody(4096).string());
                session = reply.getString("id");
                detailedControls = reply.optBoolean("controlDetails");
                if (!session.matches("[a-f0-9-]{36}")) throw new IOException("Invalid session");
                if (target != null && !reply.optBoolean("controls"))
                    throw new SessionEnded("请将 Windows 配套服务更新到 0.9.4 后再开启电脑翻页。");
            }
            if (stopping) return;
            projection.registerCallback(callback, main);
            resize(bounds.getWidth(), bounds.getHeight());
            frames = new ReaderFrameBuffer(SystemClock.elapsedRealtime());
            worker.post(this::frame);
            if (target != null) main.post(() -> pollControls(null, null));
        } catch (SessionEnded error) {
            finish(error.getMessage());
        } catch (Exception error) {
            finish("无法连接电脑的跨网阅读窗，请检查隧道和电脑状态。");
        }
    }

    private void pollControls(String acknowledged, String status) {
        if (stopping) return;
        Request.Builder poll = request("control", EMPTY).newBuilder();
        if (acknowledged != null) {
            poll.header("X-CMR-Reader-Command", acknowledged);
            poll.header("X-CMR-Reader-Result", status);
        }
        controlCall = CONTROL_HTTP.newCall(poll.build());
        controlCall.enqueue(new Callback() {
            @Override public void onFailure(Call call, IOException error) {
                main.postDelayed(() -> pollControls(acknowledged, status), 750);
            }

            @Override public void onResponse(Call call, Response response) {
                try (response) {
                    if (response.code() == 410 || response.code() == 401) {
                        finish(replyError(response));
                    } else if (response.code() == 204) {
                        main.post(() -> pollControls(null, null));
                    } else if (response.code() == 200) {
                        JSONObject command = new JSONObject(response.peekBody(1024).string());
                        String id = command.getString("id");
                        String action = command.getString("action");
                        if (!id.matches("[a-f0-9-]{36}")) throw new IOException("Invalid gesture ID");
                        main.post(() -> runGesture(id, action));
                    } else {
                        onFailure(call, new IOException("Control poll not accepted"));
                    }
                } catch (Exception error) {
                    onFailure(call, new IOException(error));
                }
            }
        });
    }

    private void runGesture(String id, String action) {
        if (stopping) return;
        if (!"sharing".equals(currentState)) {
            pollControls(id, "interrupted");
            return;
        }
        try {
            ReaderGestureService.send(target, action, result -> {
                if (!detailedControls) {
                    if ("locked".equals(result) || "keyboard".equals(result)) result = "wrong-app";
                    else if ("window-unavailable".equals(result)) result = "interrupted";
                }
                pollControls(id, result);
            });
        } catch (RuntimeException error) {
            pollControls(id, "unavailable");
        }
    }

    private void resize(int width, int height) {
        if (width <= 0 || height <= 0) return;
        float ratio = Math.min(1f, Math.min(520f / Math.min(width, height), 1200f / Math.max(width, height)));
        int w = Math.max(2, Math.round(width * ratio / 2) * 2);
        int h = Math.max(2, Math.round(height * ratio / 2) * 2);
        if (capture != null && capture.getWidth() == w && capture.getHeight() == h) return;
        replaceCaptureSurface(w, h);
        awaitingNewFrame = true;
        retriedCaptureSurface = false;
        waitingForFrameSince = SystemClock.elapsedRealtime();
    }

    private void replaceCaptureSurface(int w, int h) {
        ImageReader next = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3);
        try {
            if (display == null) {
                display = projection.createVirtualDisplay(getString(R.string.app_name), w, h, density,
                        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, next.getSurface(), null, worker);
                if (display == null) throw new IllegalStateException("No virtual display");
            } else {
                if (capture == null || capture.getWidth() != w || capture.getHeight() != h) display.resize(w, h, density);
                display.setSurface(next.getSurface());
            }
        } catch (RuntimeException error) {
            next.close();
            throw error;
        }
        if (capture != null) capture.close();
        capture = next;
    }

    private void frame() {
        if (stopping) return;
        try {
            byte[] captured = nextJpeg();
            long now = SystemClock.elapsedRealtime();
            if (captured != null) {
                frames.capture(captured);
                awaitingNewFrame = false;
            }
            if (awaitingNewFrame) {
                long waiting = now - waitingForFrameSince;
                if (waiting > 18_000) throw new SessionEnded("手机暂未取得共享画面。请重新授权共享，并确认选中了正确的画面。");
                if (waiting > 6_000 && !retriedCaptureSurface) {
                    retriedCaptureSurface = true;
                    replaceCaptureSurface(capture.getWidth(), capture.getHeight());
                    currentDetail = "正在恢复手机画面…";
                }
            }
            byte[] jpeg = frames.next(now, !awaitingNewFrame);
            if (jpeg != null) {
                try (Response response = execute("frame", RequestBody.create(jpeg, JPEG))) {
                    if (response.code() == 410 || response.code() == 401) throw new SessionEnded(replyError(response));
                    if (!response.isSuccessful()) throw new IOException("Frame not accepted");
                }
                frames.acknowledge(jpeg, SystemClock.elapsedRealtime());
                currentState = "sharing";
                currentDetail = "";
            }
        } catch (SessionEnded error) {
            finish(error.getMessage());
            return;
        } catch (IOException error) {
            if (SystemClock.elapsedRealtime() - frames.lastDelivery() > 15_000) {
                finish("已采集画面，但电脑未确认收到。请检查连接后重新投屏。");
                return;
            }
            currentState = "connecting";
            currentDetail = "已采集画面，正在重试发送…";
        } catch (RuntimeException error) {
            finish("画面采集已中断，请重新开始。");
            return;
        }
        if (!stopping) worker.postDelayed(this::frame, FRAME_INTERVAL);
    }

    private byte[] nextJpeg() {
        try (Image image = capture.acquireLatestImage()) {
            if (image == null) return null;
            Image.Plane plane = image.getPlanes()[0];
            int strideWidth = plane.getRowStride() / plane.getPixelStride();
            int height = image.getHeight();
            if (workspace == null || workspace.getWidth() != strideWidth || workspace.getHeight() != height) {
                if (workspace != null) workspace.recycle();
                workspace = Bitmap.createBitmap(strideWidth, height, Bitmap.Config.ARGB_8888);
            }
            var pixels = plane.getBuffer();
            int fullBytes = workspace.getByteCount();
            if (pixels.remaining() < fullBytes) {
                var padded = java.nio.ByteBuffer.allocate(fullBytes);
                padded.put(pixels);
                padded.rewind();
                pixels = padded;
            }
            workspace.copyPixelsFromBuffer(pixels);
            Bitmap visible = Bitmap.createBitmap(workspace, 0, 0, image.getWidth(), height);
            try (ByteArrayOutputStream out = new ByteArrayOutputStream(48_000)) {
                visible.compress(Bitmap.CompressFormat.JPEG, 65, out);
                if (out.size() > MAX_FRAME_BYTES) {
                    out.reset();
                    visible.compress(Bitmap.CompressFormat.JPEG, 40, out);
                }
                if (out.size() > MAX_FRAME_BYTES) {
                    Bitmap smaller = Bitmap.createScaledBitmap(visible, Math.max(1, visible.getWidth() / 2),
                            Math.max(1, visible.getHeight() / 2), true);
                    try {
                        out.reset();
                        smaller.compress(Bitmap.CompressFormat.JPEG, 45, out);
                    } finally {
                        if (smaller != visible) smaller.recycle();
                    }
                }
                return out.size() <= MAX_FRAME_BYTES ? out.toByteArray() : null;
            } catch (IOException error) {
                throw new IllegalStateException(error);
            } finally {
                if (visible != workspace) visible.recycle();
            }
        }
    }

    private Request request(String action, RequestBody body) {
        Request.Builder result = new Request.Builder().url(address.resolve("/api/reader/" + action))
                .header("Authorization", "Bearer " + token).header("ngrok-skip-browser-warning", "1").post(body);
        if (session != null) result.header("X-CMR-Reader-Session", session);
        if (target != null && "start".equals(action)) result.header("X-CMR-Reader-Controls", "1");
        return result.build();
    }

    private Response execute(String action, RequestBody body) throws IOException {
        Call call = HTTP.newCall(request(action, body));
        inFlight = call;
        if (stopping) call.cancel();
        return call.execute();
    }

    private String replyError(Response response) {
        try {
            return new JSONObject(response.peekBody(4096).string()).getString("error");
        } catch (Exception error) {
            return "电脑未能确认投屏，请检查跨网阅读窗。";
        }
    }

    private void finish(String message) {
        main.post(() -> {
            if (stopping) return;
            currentDetail = message;
            stopSelf();
        });
    }

    @Override public void onDestroy() {
        stopping = true;
        currentState = "idle";
        if (inFlight != null) inFlight.cancel();
        if (controlCall != null) controlCall.cancel();
        if (worker != null) {
            worker.removeCallbacksAndMessages(null);
            worker.post(() -> {
                if (display != null) display.release();
                if (capture != null) capture.close();
                if (workspace != null) workspace.recycle();
                if (projection != null) {
                    projection.unregisterCallback(callback);
                    projection.stop();
                }
                if (session != null) {
                    try (Response ignored = HTTP.newCall(request("stop", EMPTY)).execute()) {}
                    catch (IOException ignored) {}
                }
                thread.quitSafely();
            });
        } else if (projection != null) projection.stop();
        super.onDestroy();
    }

    private static final class SessionEnded extends IOException {
        SessionEnded(String message) { super(message); }
    }
}
