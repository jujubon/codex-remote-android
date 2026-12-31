package dev.codexmobile.remote;

import static org.junit.Assert.*;

import android.content.Context;
import androidx.test.core.app.ApplicationProvider;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class LaunchAppearanceTest {
    private final Context context = ApplicationProvider.getApplicationContext();

    private int read(boolean systemDark, int hour, int minute) {
        return LaunchAppearance.read(context, systemDark, 60 * hour + minute).color;
    }

    @Test public void defaultAndCustomClockMatchTheWebThemeIncludingMidnight() {
        assertEquals(0xff101218, read(false, 6, 59));
        assertEquals(0xfff7f6fa, read(true, 7, 0));
        assertEquals(0xff101218, read(false, 19, 0));
        LaunchAppearance.remember(context, "clock", "light", "21:15", "05:30", "#F8F6F0");
        assertEquals(0xff101218, read(false, 21, 14));
        assertEquals(0xfff8f6f0, read(false, 21, 15));
        assertEquals(0xfff8f6f0, read(true, 0, 0));
        assertEquals(0xff101218, read(false, 5, 30));
    }

    @Test public void manualPreferenceWinsAndSystemSwitchDiscardsWrongBrightness() {
        LaunchAppearance.remember(context, "dark", "dark", "07:00", "19:00", "#141324");
        assertEquals(0xff141324, read(false, 12, 0));
        LaunchAppearance.remember(context, "light", "light", "07:00", "19:00", "#F6F4FC");
        assertEquals(0xfff6f4fc, read(true, 3, 0));
        LaunchAppearance.remember(context, "system", "dark", "07:00", "19:00", "#101a14");
        assertEquals(0xff101a14, read(true, 11, 0));
        assertEquals(0xfff7f6fa, read(false, 23, 0));
    }

    @Test public void malformedParametersLeaveTheLastValidColorUntouched() {
        LaunchAppearance.remember(context, "dark", "dark", "07:00", "19:00", "#141324");
        for (String hex : new String[] { null, "#fff", "red", "#ffffffff", "#ffffff", "#00CCEE" }) {
            assertThrows(IllegalArgumentException.class, () ->
                LaunchAppearance.remember(context, "dark", "dark", "07:00", "19:00", hex));
        }
        assertThrows(IllegalArgumentException.class, () ->
            LaunchAppearance.remember(context, "dark", "light", "07:00", "19:00", "#ffffff"));
        assertThrows(IllegalArgumentException.class, () ->
            LaunchAppearance.remember(context, "clock", "light", "24:00", "19:00", "#ffffff"));
        assertThrows(IllegalArgumentException.class, () ->
            LaunchAppearance.remember(context, "clock", "light", "06:00", "06:00", "#ffffff"));
        assertEquals(0xff141324, read(true, 6, 0));
    }

    @Test public void onlyThePackagedPageMayUpdateTheLaunchColor() {
        String local = "https://localhost";
        assertTrue(LaunchAppearance.localPage(local, local + "/"));
        assertTrue(LaunchAppearance.localPage(local, local + "/index.html#start"));
        for (String address : new String[] { null, "http://localhost/", "https://localhost.invalid/",
                "https://localhost:1234/", "https://localhost@example.invalid/", "https://localhost/other",
                "file:///index.html", "data:text/html,sample", "%%" }) {
            assertFalse(LaunchAppearance.localPage(local, address));
        }
        assertFalse(LaunchAppearance.localPage("https://example.invalid", "https://example.invalid/"));
    }
}
