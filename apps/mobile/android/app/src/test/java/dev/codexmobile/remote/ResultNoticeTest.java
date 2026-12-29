package dev.codexmobile.remote;

import org.junit.Test;
import static org.junit.Assert.*;

public class ResultNoticeTest {
    @Test public void onlyNormalSuccessSharesItsOwnThreadSlot() {
        String results = CodexNotificationChannels.TASK_RESULTS;
        String tag = ResultNotice.tag("first", true, results);
        assertNotNull(tag);
        assertEquals(tag, ResultNotice.tag("first", true, results));
        assertNotEquals(tag, ResultNotice.tag("next", true, results));
        assertNull(ResultNotice.tag("", true, results));
        assertNull(ResultNotice.tag("first", false, results));
        assertNull(ResultNotice.tag("first", true, CodexNotificationChannels.TASK_PROBLEMS));
        assertNull(ResultNotice.tag("first", true, CodexNotificationChannels.APPROVALS));
        assertNull(ResultNotice.tag("first", true, CodexNotificationChannels.INPUTS));
    }
}
