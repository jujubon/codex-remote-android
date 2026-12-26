package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;
import androidx.test.core.app.ApplicationProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.Calendar;
import java.util.TimeZone;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class TodayWidgetTest {
    private final Application context = ApplicationProvider.getApplicationContext();

    @Test
    public void widgetSkipsDaysOutsideTheSelectedSchedule() {
        Calendar now = Calendar.getInstance(TimeZone.getTimeZone("Asia/Shanghai"));
        now.clear();
        now.set(2026, Calendar.DECEMBER, 6, 13, 0); // Sunday
        context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).edit().putString("codex.remote.personal-todos",
                "[{\"id\":-1000000041,\"dailyTimes\":[\"12:00\",\"18:00\"],\"repeat\":{\"kind\":\"weekdays\"}}]").apply();
        assertEquals(0, TodayWidget.pendingTodos(context, now).size());
        now.add(Calendar.DATE, 1);
        assertEquals(2, TodayWidget.pendingTodos(context, now).size());
    }

    @Test
    public void expandedRowsKeepSeparateClickTargetsAndSkipCompletedTimes() {
        Calendar now = Calendar.getInstance(TimeZone.getTimeZone("Asia/Shanghai"));
        now.clear();
        now.set(2026, Calendar.DECEMBER, 6, 13, 0);
        context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).edit().putString("codex.remote.personal-todos",
                "[{\"id\":-1000000041,\"title\":\"测试待办\",\"dailyTimes\":[\"12:00\",\"18:00\"],"
                + "\"dailyCompletion\":{\"day\":\"2026-12-06\",\"times\":[\"12:00\"]}},"
                + "{\"id\":-1000000042,\"title\":\"另一项\",\"dailyTimes\":[\"20:00\"]}]").apply();
        var todos = TodayWidget.pendingTodos(context, now);
        assertEquals(2, todos.size());
        assertEquals("18:00", todos.get(0).label);
        View view = TodayWidget.views(context, 80, true, todos, "继续练背", "已完成 8/24 组")
                .apply(context, new FrameLayout(context));
        assertEquals("已完成 8/24 组", ((TextView) view.findViewById(R.id.widget_training_detail)).getText().toString());
        assertTrue(view.findViewById(R.id.widget_training).performClick());
        assertEquals(TodayWidget.TRAINING_URI, Shadows.shadowOf(context).getNextStartedActivity().getDataString());
        assertTrue(view.findViewById(R.id.widget_todo_second).performClick());
        assertEquals("rovedock-todo://open/-1000000042", Shadows.shadowOf(context).getNextStartedActivity().getDataString());
        assertTrue(view.findViewById(R.id.widget_todo).performClick());
        assertEquals("rovedock-todo://open/-1000000041", Shadows.shadowOf(context).getNextStartedActivity().getDataString());

        View compact = TodayWidget.views(context, 80, false, todos, "今天练胸", "查看今天的训练安排")
                .apply(context, new FrameLayout(context));
        assertEquals(View.GONE, compact.findViewById(R.id.widget_todo_second).getVisibility());
    }

    @Test
    public void consumesTheLatestTapOnlyOnceAndIgnoresUnrelatedIntents() {
        var plugin = new TodayWidgetPlugin();
        plugin.handleOnNewIntent(new Intent(TodayWidget.ACTION_OPEN, Uri.parse(TodayWidget.TRAINING_URI)));
        plugin.handleOnNewIntent(new Intent(Intent.ACTION_VIEW, Uri.parse("rovedock-todo://open/-1000000041")));
        plugin.handleOnNewIntent(new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.test")));
        var call = new CapturedEntry();
        plugin.consumeEntry(call);
        assertEquals("rovedock-todo://open/-1000000041", call.data.getString("url"));
        plugin.consumeEntry(call);
        assertFalse(call.data.has("url"));
        plugin.handleOnNewIntent(new Intent(Intent.ACTION_VIEW, Uri.parse(TodayWidget.TRAINING_URI)));
        plugin.consumeEntry(call);
        assertEquals(TodayWidget.TRAINING_URI, call.data.getString("url"));
    }

    private static final class CapturedEntry extends PluginCall {
        JSObject data;
        CapturedEntry() { super(null, "TodayWidget", "test", "consumeEntry", new JSObject()); }
        @Override public void resolve(JSObject value) { data = value; }
    }
}
