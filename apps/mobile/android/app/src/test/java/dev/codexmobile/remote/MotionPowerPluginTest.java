package dev.codexmobile.remote;

import static org.junit.Assert.*;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.os.PowerManager;
import androidx.test.core.app.ApplicationProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class MotionPowerPluginTest {
    private static Intent battery(int level, int scale) {
        return new Intent(Intent.ACTION_BATTERY_CHANGED)
            .putExtra(BatteryManager.EXTRA_LEVEL, level).putExtra(BatteryManager.EXTRA_SCALE, scale)
            .putExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_DISCHARGING);
    }

    @Test public void thresholdUsesTheScaleAndExcludesChargingOrInvalidSamples() {
        assertTrue(MotionPowerPlugin.lowBattery(battery(40, 200)));
        assertTrue(MotionPowerPlugin.lowBattery(battery(0, 100)));
        assertFalse(MotionPowerPlugin.lowBattery(battery(41, 200)));
        assertFalse(MotionPowerPlugin.lowBattery(battery(-1, 100)));
        assertFalse(MotionPowerPlugin.lowBattery(battery(0, 0)));
        assertFalse(MotionPowerPlugin.lowBattery(battery(10, 100).putExtra(BatteryManager.EXTRA_PRESENT, false)));
        assertFalse(MotionPowerPlugin.lowBattery(battery(10, 100)
            .putExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_CHARGING)));
        assertFalse(MotionPowerPlugin.lowBattery(null));
    }

    private static final class FakeContext extends ContextWrapper {
        Intent sticky = battery(20, 100);
        BroadcastReceiver active;
        int stops;
        boolean denied;
        FakeContext() { super(ApplicationProvider.getApplicationContext()); }
        @Override public Intent registerReceiver(BroadcastReceiver receiver, IntentFilter filter) {
            if (denied) throw new SecurityException();
            assertTrue(filter.hasAction(Intent.ACTION_BATTERY_CHANGED));
            if (receiver != null) {
                assertNull(active);
                assertTrue(filter.hasAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED));
                active = receiver;
            }
            return sticky;
        }
        @Override public void unregisterReceiver(BroadcastReceiver receiver) {
            assertSame(active, receiver);
            active = null;
            stops++;
        }
    }

    private static final class Capture extends MotionPowerPlugin {
        final FakeContext context = new FakeContext();
        int changes;
        boolean low;
        @Override public Context getContext() { return context; }
        @Override protected void notifyListeners(String event, JSObject state) {
            assertEquals("change", event);
            assertEquals(2, state.length());
            assertTrue(state.opt("saver") instanceof Boolean);
            assertTrue(state.opt("low") instanceof Boolean);
            low = state.optBoolean("low");
            changes++;
        }
    }

    @Test public void watchesOnlyInForegroundAndDropsDuplicatesAndLateCallbacks() {
        Capture plugin = new Capture();
        plugin.handleOnResume();
        plugin.handleOnResume();
        FakeContext context = plugin.context;
        BroadcastReceiver first = context.active;
        assertTrue(plugin.low);
        first.onReceive(context, battery(17, 100));
        assertEquals(1, plugin.changes);
        first.onReceive(context, battery(21, 100));
        assertEquals(2, plugin.changes);
        assertFalse(plugin.low);
        plugin.handleOnPause();
        plugin.handleOnStop();
        assertNull(context.active);
        first.onReceive(context, battery(8, 100));
        assertEquals(2, plugin.changes);
        plugin.handleOnResume();
        assertEquals(3, plugin.changes);
        first.onReceive(context, battery(81, 100));
        assertEquals(3, plugin.changes);
        plugin.handleOnDestroy();
        assertNull(context.active);
        assertEquals(2, context.stops);
    }

    @Test public void unavailableBroadcastsStillResolveTwoBooleansWithoutALiveReceiver() {
        Capture plugin = new Capture();
        plugin.context.denied = true;
        plugin.handleOnResume();
        class StateCall extends PluginCall {
            JSObject state;
            StateCall() { super(null, "MotionPower", "test", "getState", new JSObject()); }
            @Override public void resolve(JSObject result) { state = result; }
        }
        StateCall call = new StateCall();
        plugin.getState(call);
        assertEquals(2, call.state.length());
        assertFalse(call.state.optBoolean("low"));
        assertTrue(call.state.opt("saver") instanceof Boolean);
        assertNull(plugin.context.active);
    }
}
