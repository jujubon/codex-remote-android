package dev.codexmobile.remote;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

@CapacitorPlugin(name = "CompanionUpdate")
public class CompanionUpdatePlugin extends Plugin {
    private static final String RELEASE = "https://github.com/jujubon/codex-remote-android/releases/download/";
    private static final long MAX_BYTES = 100L * 1024 * 1024;
    private static final String VERSION_PATTERN = "\\d{1,5}\\.\\d{1,5}\\.\\d{1,5}";
    private static final Pattern RELEASE_APK = Pattern.compile("Codex-Remote-(" + VERSION_PATTERN + ")\\.apk");
    private CompanionUpdateAttempt active;
    private PluginCall installCall;
    private volatile JSObject progress;

    @PluginMethod
    public void getProgress(PluginCall call) {
        JSObject snapshot = progress;
        call.resolve(snapshot == null ? new JSObject().put("stage", "idle") : snapshot);
    }

    @PluginMethod
    public synchronized void cancel(PluginCall call) {
        boolean cancelled = cancelActive(call.getString("attemptId", ""));
        call.resolve(new JSObject().put("cancelled", cancelled));
    }

    private synchronized boolean cancelActive(String id) {
        if (active == null || !active.cancel(id)) return false;
        finishUpdate(active).resolve(new JSObject().put("state", "cancelled"));
        return true;
    }

    @Override protected synchronized void handleOnDestroy() {
        if (active != null) cancelActive(active.id);
        super.handleOnDestroy();
    }

    @PluginMethod
    public synchronized void install(PluginCall call) {
        String version = call.getString("version", "");
        String sha = call.getString("sha256", "");
        long expected = call.getInt("bytes", 0);
        if (!version.matches(VERSION_PATTERN) || !sha.matches("[0-9a-f]{64}")) {
            call.reject("发布包缺少有效的校验值。");
            return;
        }
        if (active != null) {
            call.resolve(new JSObject().put("state", "inProgress"));
            return;
        }
        CompanionUpdateAttempt attempt = new CompanionUpdateAttempt();
        active = attempt;
        installCall = call;
        publishProgress(attempt, version, "preparing", 0, 0);
        attempt.start(() -> prepare(attempt, version, sha, expected));
    }

    private void prepare(CompanionUpdateAttempt attempt, String version, String sha, long expected) {
        File part = null;
        try {
            attempt.check();
            File folder = updateCache(getContext());
            File apk = new File(folder, "Codex-Remote-" + version + ".apk");
            part = attempt.partial(folder);
            if (!folder.isDirectory() && !folder.mkdirs() && !folder.isDirectory()) throw new IOException("无法创建更新缓存。");
            if (!apk.isFile() || apk.length() > MAX_BYTES || !sha.equals(fileDigest(attempt, apk))) {
                download(attempt, version, new URL(RELEASE + "v" + version + "/" + apk.getName()), part,
                    expected > 0 && expected <= MAX_BYTES ? expected : 0);
                if (!sha.equals(fileDigest(attempt, part))) throw new IOException("APK 校验失败，请重试。");
                attempt.keepVerified(apk);
            } else {
                publishProgress(attempt, version, "verifying", apk.length(), apk.length());
            }
            attempt.check();
            PackageInfo info = getContext().getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
            if (info == null || !getContext().getPackageName().equals(info.packageName) || !version.equals(info.versionName)) {
                attempt.discardInvalid(apk);
                throw new IOException("APK 的应用标识或版本不匹配。");
            }
            attempt.check();
            getActivity().runOnUiThread(() -> openInstaller(attempt, apk));
        } catch (Exception error) {
            PluginCall call = finishUpdate(attempt);
            if (call != null) call.reject(error instanceof IOException && error.getMessage() != null && error.getMessage().endsWith("。")
                ? error.getMessage() : "无法下载手机更新，请检查网络后重试。");
        } finally {
            if (part != null) part.delete();
        }
    }

    private static File updateCache(Context context) {
        return new File(context.getCacheDir(), "companion-update");
    }

    static void clearInstalledArchives(Context context) {
        try {
            PackageInfo installed = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            clearInstalledArchives(updateCache(context), installed.versionName);
        } catch (PackageManager.NameNotFoundException ignored) {
            // Without an installed version, leave the cached APKs available for retry.
        }
    }

    static void clearInstalledArchives(File folder, String installedVersion) {
        if (installedVersion == null || !installedVersion.matches(VERSION_PATTERN)) return;
        File[] cached = folder.listFiles();
        if (cached == null) return;
        String[] installed = installedVersion.split("\\.");
        long abandonedBefore = System.currentTimeMillis() - java.util.concurrent.TimeUnit.DAYS.toMillis(1);
        for (File file : cached) {
            // Process death can bypass finally. Only remove our own stale partials,
            // never the worker's current download or a verified future APK.
            if (file.isFile() && file.getName().matches("download(?:-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?\\.part")
                && file.lastModified() > 0 && file.lastModified() < abandonedBefore) {
                file.delete();
                continue;
            }
            Matcher match = RELEASE_APK.matcher(file.getName());
            if (!file.isFile() || !match.matches()) continue;
            String[] candidate = match.group(1).split("\\.");
            int order = 0;
            for (int part = 0; part < installed.length && order == 0; part++) {
                order = Integer.compare(Integer.parseInt(candidate[part]), Integer.parseInt(installed[part]));
            }
            if (order <= 0) file.delete();
        }
    }

    private void openInstaller(CompanionUpdateAttempt attempt, File apk) {
        String state;
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
                intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName()));
                state = "permission";
            } else {
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                state = "installer";
            }
            if (!attempt.handoff()) return;
            getActivity().startActivity(intent);
        } catch (RuntimeException error) {
            PluginCall call = finishUpdate(attempt);
            if (call != null) call.reject("无法打开 Android 安装界面，请从发布页下载安装。");
            return;
        }
        PluginCall call = finishUpdate(attempt);
        if (call != null) call.resolve(new JSObject().put("state", state));
    }

    // Only the owner can clear its progress and settle its original install call.
    // The old worker may return after cancellation, including after a retry.
    private synchronized PluginCall finishUpdate(CompanionUpdateAttempt attempt) {
        if (active != attempt) return null;
        PluginCall call = installCall;
        active = null;
        installCall = null;
        progress = null;
        notifyListeners("downloadProgress", new JSObject().put("stage", "idle").put("attemptId", attempt.id));
        return call;
    }

    private synchronized void publishProgress(CompanionUpdateAttempt attempt, String version, String stage, long downloaded, long total) {
        if (active != attempt) return;
        JSObject next = new JSObject().put("version", version).put("stage", stage)
            .put("attemptId", attempt.id).put("downloadedBytes", downloaded);
        if (total > 0) next.put("totalBytes", total);
        progress = next;
        notifyListeners("downloadProgress", next);
    }

    private void download(CompanionUpdateAttempt attempt, String version, URL url, File destination, long expected) throws IOException {
        long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.MINUTES.toNanos(4);
        for (int redirects = 0; redirects < 4; redirects++) {
            attempt.check();
            String host = url.getHost().toLowerCase(Locale.ROOT);
            if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null ||
                (url.getPort() != -1 && url.getPort() != 443) ||
                !("github.com".equals(host) || "release-assets.githubusercontent.com".equals(host) ||
                  "objects.githubusercontent.com".equals(host))) throw new IOException("更新下载地址无效。");
            HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(12000);
            connection.setReadTimeout(20000);
            try {
                attempt.connected(connection::disconnect);
                int status = connection.getResponseCode();
                attempt.check();
                if (status >= 300 && status < 400) {
                    String location = connection.getHeaderField("Location");
                    if (location == null) throw new IOException("更新下载地址无效。");
                    url = new URL(url, location);
                    continue;
                }
                long contentLength = connection.getContentLengthLong();
                long total = expected > 0 ? expected : contentLength;
                if (status != 200 || total > MAX_BYTES || (expected > 0 && contentLength >= 0 && contentLength != expected)) {
                    throw new IOException("更新包下载失败。");
                }
                publishProgress(attempt, version, "downloading", 0, total);
                attempt.check();
                try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(destination)) {
                    byte[] buffer = new byte[65536];
                    long size = 0;
                    long reportAfter = System.nanoTime() + 150_000_000L;
                    int length;
                    while (true) {
                        attempt.check();
                        length = input.read(buffer);
                        attempt.check();
                        if (length < 0) break;
                        size += length;
                        if (size > MAX_BYTES || (total > 0 && size > total) || System.nanoTime() > deadline) {
                            throw new IOException("更新包下载超时或超过大小限制。");
                        }
                        output.write(buffer, 0, length);
                        long now = System.nanoTime();
                        if (now >= reportAfter) {
                            publishProgress(attempt, version, "downloading", size, total);
                            reportAfter = now + 150_000_000L;
                        }
                    }
                    if (total > 0 && size != total) throw new IOException("更新包下载不完整。");
                    publishProgress(attempt, version, "verifying", size, total);
                }
                return;
            } finally {
                attempt.disconnected();
                connection.disconnect();
            }
        }
        throw new IOException("更新下载地址无效。");
    }

    static String fileDigest(CompanionUpdateAttempt attempt, File file) throws Exception {
        attempt.check();
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[65536];
            int length;
            while ((length = input.read(buffer)) != -1) {
                attempt.check();
                digest.update(buffer, 0, length);
            }
            attempt.check();
        }
        StringBuilder hex = new StringBuilder(64);
        for (byte value : digest.digest()) hex.append(String.format(Locale.ROOT, "%02x", value & 255));
        return hex.toString();
    }
}
