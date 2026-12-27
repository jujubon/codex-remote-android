package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class CodexBackgroundSocketTest {
    @Test
    public void retiredRelayPreferenceUsesNormalStartupBeforeTheWebViewRuns() {
        for (String mode : new String[] {"smart", "normal", "fast", "save"}) {
            assertEquals(mode, CodexBackgroundSocket.routeMode(mode));
        }
        assertEquals("smart", CodexBackgroundSocket.routeMode("mqtt"));
        assertEquals("smart", CodexBackgroundSocket.routeMode(null));
    }

    @Test
    public void approvalKeysSeparateNumbersAndStringsAndEscapePrefixes() {
        assertEquals("7", CodexBackgroundSocket.approvalKey(7));
        assertEquals("~7", CodexBackgroundSocket.approvalKey("7"));
        assertEquals("~~7", CodexBackgroundSocket.approvalKey("~7"));
        assertEquals("desktop:thread:7", CodexBackgroundSocket.approvalKey("desktop:thread:7"));
    }

    @Test
    public void notificationIdsMatchWebViewHashForAsciiAndUnicode() {
        assertEquals(223193211, CodexBackgroundSocket.notificationId("approval:123"));
        assertEquals(2017451920, CodexBackgroundSocket.notificationId("turn:thread:turn"));
        assertEquals(2019956927, CodexBackgroundSocket.notificationId("attention:approval:任务"));
        assertEquals(1397803963, CodexBackgroundSocket.notificationId("turn:任务:完成"));
    }

    @Test
    public void integerMinHashUsesSafePositiveId() {
        assertEquals(1, CodexBackgroundSocket.notificationId("polygenelubricants"));
    }
}
