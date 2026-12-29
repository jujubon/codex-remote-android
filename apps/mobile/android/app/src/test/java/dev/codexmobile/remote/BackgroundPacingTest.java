package dev.codexmobile.remote;

import org.junit.Test;
import static org.junit.Assert.*;

public class BackgroundPacingTest {
    @Test public void keepsQuickRecoveryAndSpacesRepeatedFailures() {
        for (int i = 1; i <= 5; i++) {
            assertEquals(800L << (i - 1), BackgroundPacing.retryDelay(i, true, false));
            assertEquals(BackgroundPacing.retryDelay(i, false, false), BackgroundPacing.retryDelay(i, true, false));
        }
        assertEquals(20_000L, BackgroundPacing.retryDelay(90, false, false));
        assertEquals(40_000L, BackgroundPacing.retryDelay(90, true, false));
    }

    @Test public void offlineSafetyCheckIsInfrequentAndClearsOnNetworkRecovery() {
        assertEquals(60_000L, BackgroundPacing.retryDelay(1, true, true));
        assertEquals(60_000L, BackgroundPacing.retryDelay(90, false, true));
        assertEquals(800L, BackgroundPacing.retryDelay(1, true, false));
    }
}
