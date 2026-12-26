package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InterruptedIOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class CompanionUpdateAttemptTest {
    @Rule public TemporaryFolder cache = new TemporaryFolder();

    @Test public void cancellationInterruptsWorkerAndDisconnectsOnlyItsCurrentRequest() throws Exception {
        CompanionUpdateAttempt attempt = new CompanionUpdateAttempt();
        CountDownLatch connected = new CountDownLatch(1);
        CountDownLatch disconnected = new CountDownLatch(1);
        CountDownLatch interrupted = new CountDownLatch(1);
        AtomicBoolean oldRequest = new AtomicBoolean();
        attempt.connected(() -> oldRequest.set(true));
        attempt.disconnected();
        attempt.start(() -> {
            try {
                attempt.connected(disconnected::countDown);
                connected.countDown();
                new CountDownLatch(1).await(5, TimeUnit.SECONDS);
            } catch (InterruptedException expected) {
                interrupted.countDown();
            } catch (InterruptedIOException unexpected) {
                throw new AssertionError(unexpected);
            }
        });
        assertTrue(connected.await(5, TimeUnit.SECONDS));
        assertFalse(attempt.cancel("stale"));
        assertTrue(attempt.cancel(attempt.id));
        assertTrue(interrupted.await(5, TimeUnit.SECONDS));
        assertTrue(disconnected.await(5, TimeUnit.SECONDS));
        assertFalse(oldRequest.get());
        assertFalse(attempt.cancel(attempt.id));
        assertThrows(InterruptedIOException.class, () -> attempt.connected(() -> {}));
        assertFalse(attempt.handoff());
    }

    @Test public void cleanupOnlyRemovesAbandonedStagingFiles() throws Exception {
        File folder = cache.getRoot();
        File expired = new CompanionUpdateAttempt().partial(folder);
        File current = new CompanionUpdateAttempt().partial(folder);
        assertTrue(expired.createNewFile());
        assertTrue(expired.setLastModified(System.currentTimeMillis() - TimeUnit.DAYS.toMillis(2)));
        assertTrue(current.createNewFile());
        CompanionUpdatePlugin.clearInstalledArchives(folder, "1.34.0");
        assertFalse(expired.exists());
        assertTrue(current.exists());
    }

    @Test public void delayedCancellationCannotUndoHandoffOrCancelRetry() {
        CompanionUpdateAttempt first = new CompanionUpdateAttempt();
        assertTrue(first.handoff());
        assertFalse(first.cancel(first.id));
        assertFalse(first.handoff());
        CompanionUpdateAttempt retry = new CompanionUpdateAttempt();
        assertNotEquals(first.id, retry.id);
        assertFalse(retry.cancel(first.id));
        assertTrue(retry.handoff());
    }

    @Test public void cancelledVerificationCannotReplaceOrDeleteARetryAndVerifiedApkRemainsReusable() throws Exception {
        CompanionUpdateAttempt old = new CompanionUpdateAttempt();
        CompanionUpdateAttempt retry = new CompanionUpdateAttempt();
        File folder = cache.getRoot();
        File apk = new File(folder, "Codex-Remote-1.35.0.apk");
        File oldPart = old.partial(folder);
        File newPart = retry.partial(folder);
        assertNotEquals(oldPart, newPart);
        assertTrue(oldPart.createNewFile());
        assertTrue(old.cancel(old.id));
        assertThrows(InterruptedIOException.class, () -> CompanionUpdatePlugin.fileDigest(old, oldPart));
        assertThrows(InterruptedIOException.class, () -> old.keepVerified(apk));
        assertFalse(apk.exists());
        try (FileOutputStream stream = new FileOutputStream(newPart)) { stream.write(42); }
        String digest = CompanionUpdatePlugin.fileDigest(retry, newPart);
        retry.keepVerified(apk);
        assertFalse(newPart.exists());
        assertTrue(retry.cancel(retry.id));
        assertFalse(retry.handoff());
        assertThrows(InterruptedIOException.class, () -> old.discardInvalid(apk));
        assertTrue(oldPart.delete());
        assertEquals(digest, CompanionUpdatePlugin.fileDigest(new CompanionUpdateAttempt(), apk));
    }
}
