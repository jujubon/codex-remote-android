package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class CompanionUpdateCancellationTest {
    private static class Call extends PluginCall {
        JSObject result;
        int completions;
        Call(String method, JSObject data) { super(null, "CompanionUpdate", "test", method, data); }
        @Override public void resolve(JSObject data) { result = data; completions++; }
        @Override public void reject(String message) { completions++; }
    }

    private static class TestPlugin extends CompanionUpdatePlugin {
        final BlockingQueue<Thread> workers = new LinkedBlockingQueue<>();
        final CountDownLatch unwind = new CountDownLatch(1);
        JSObject last;
        @Override protected void notifyListeners(String name, JSObject data) { last = data; }
        @Override public Context getContext() {
            // Stop before cache or network I/O. Let the first attempt unwind only
            // after a second install has already taken ownership of progress.
            workers.add(Thread.currentThread());
            try { new CountDownLatch(1).await(5, TimeUnit.SECONDS); }
            catch (InterruptedException cancelled) {
                try { unwind.await(5, TimeUnit.SECONDS); }
                catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            }
            throw new IllegalStateException("simulated shutdown");
        }
        Call install() {
            Call call = new Call("install", new JSObject().put("version", "1.35.0")
                .put("sha256", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"));
            install(call);
            return call;
        }
        boolean cancel(String id) {
            Call call = new Call("cancel", new JSObject().put("attemptId", id));
            cancel(call);
            return call.result.getBool("cancelled");
        }
    }

    @Test public void cancelSettlesInstallOnceAndLateFailureCannotResetRetry() throws Exception {
        TestPlugin plugin = new TestPlugin();
        Call first = plugin.install();
        Thread worker = plugin.workers.poll(5, TimeUnit.SECONDS);
        assertNotNull(worker);
        String id = plugin.last.getString("attemptId");
        assertNotNull(id);
        assertEquals("preparing", plugin.last.getString("stage"));
        assertEquals("inProgress", plugin.install().result.getString("state"));
        assertFalse(plugin.cancel(""));
        assertTrue(plugin.cancel(id));
        assertEquals("cancelled", first.result.getString("state"));
        assertEquals("idle", plugin.last.getString("stage"));
        assertEquals(id, plugin.last.getString("attemptId"));
        Call retry = plugin.install();
        Thread secondWorker = plugin.workers.poll(5, TimeUnit.SECONDS);
        assertNotNull(secondWorker);
        String retryId = plugin.last.getString("attemptId");
        assertNotEquals(id, retryId);
        assertFalse(plugin.cancel(id));
        plugin.unwind.countDown();
        worker.join(5000);
        assertFalse(worker.isAlive());
        assertEquals(1, first.completions);
        assertEquals(0, retry.completions);
        Call progress = new Call("getProgress", new JSObject());
        plugin.getProgress(progress);
        assertEquals(retryId, progress.result.getString("attemptId"));
        assertEquals("preparing", progress.result.getString("stage"));
        plugin.handleOnDestroy();
        secondWorker.join(5000);
        assertFalse(secondWorker.isAlive());
        assertEquals("cancelled", retry.result.getString("state"));
        assertEquals(1, retry.completions);
        assertFalse(plugin.cancel(retryId));
    }
}
