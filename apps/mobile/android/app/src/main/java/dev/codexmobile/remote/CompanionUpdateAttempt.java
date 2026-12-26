package dev.codexmobile.remote;

import java.io.File;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.util.UUID;

/** One download and at most one handoff to Android. No Android framework dependency. */
final class CompanionUpdateAttempt {
    final String id = UUID.randomUUID().toString();
    private enum Phase { ACTIVE, CANCELLED, HANDED_OFF }
    private volatile Phase phase = Phase.ACTIVE;
    private Thread worker;
    private Runnable disconnect;

    synchronized void start(Runnable task) {
        if (phase != Phase.ACTIVE || worker != null) return;
        worker = new Thread(task, "companion-update");
        worker.start();
    }

    void check() throws InterruptedIOException {
        if (phase != Phase.ACTIVE) throw new InterruptedIOException("更新已取消。");
    }

    synchronized void connected(Runnable disconnect) throws InterruptedIOException {
        check();
        this.disconnect = disconnect;
    }

    synchronized void disconnected() {
        disconnect = null;
    }

    synchronized boolean cancel(String requestedId) {
        if (!id.equals(requestedId) || phase != Phase.ACTIVE) return false;
        phase = Phase.CANCELLED;
        if (worker != null) worker.interrupt();
        // A blocked HTTPS read may ignore interrupt. Never wait for socket I/O
        // on the bridge, or hold up a retry if DNS is still resolving.
        Runnable close = disconnect;
        disconnect = null;
        if (close != null) {
            new Thread(() -> {
                try { close.run(); }
                catch (RuntimeException ignored) { /* The worker also disconnects in finally. */ }
            }, "companion-update-disconnect").start();
        }
        return true;
    }

    // Called on the UI thread immediately before startActivity. A queued UI
    // callback does not own the installer until it wins this transition.
    synchronized boolean handoff() {
        if (phase != Phase.ACTIVE) return false;
        phase = Phase.HANDED_OFF;
        return true;
    }

    File partial(File directory) {
        // A previous attempt may still be unwinding when a new one starts.
        return new File(directory, "download-" + id + ".part");
    }

    synchronized void keepVerified(File apk) throws IOException {
        check();
        if (!partial(apk.getParentFile()).renameTo(apk)) throw new IOException("无法保存已下载的 APK。");
    }

    synchronized void discardInvalid(File apk) throws InterruptedIOException {
        check();
        apk.delete();
    }
}
