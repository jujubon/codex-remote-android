package dev.codexmobile.remote;

import android.content.Context;
import android.content.Intent;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "TodayWidget")
public final class TodayWidgetPlugin extends Plugin {
    private static final String ENTRY_EVENT = "entryAvailable";
    private String pendingEntry;

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String url = intent.getDataString();
        // Keep accepting previously posted notifications and older launcher views.
        if ((!TodayWidget.ACTION_OPEN.equals(intent.getAction()) && !Intent.ACTION_VIEW.equals(intent.getAction())) || url == null
                || !(TodayWidget.TRAINING_URI.equals(url) || TodayWidget.TODOS_URI.equals(url)
                || url.matches("rovedock-todo://open/-1[0-9]{9}"))) return;
        synchronized (this) { pendingEntry = url; }
        notifyListeners(ENTRY_EVENT, new JSObject());
    }

    @PluginMethod
    public synchronized void consumeEntry(PluginCall call) {
        String entry = pendingEntry;
        pendingEntry = null;
        JSObject result = new JSObject();
        if (entry != null) result.put("url", entry);
        call.resolve(result);
    }

    @PluginMethod
    public void updateTraining(PluginCall call) {
        getContext().getSharedPreferences(TodayWidget.STORE, Context.MODE_PRIVATE).edit()
                .putString("day", call.getString("day", "")).putString("nextDay", call.getString("nextDay", ""))
                .putString("today", call.getString("today", "打开健身")).putString("next", call.getString("next", "打开健身"))
                .putString("later", call.getString("later", "打开健身")).putBoolean("active", Boolean.TRUE.equals(call.getBoolean("active")))
                .putString("activeTitle", call.getString("activeTitle", "继续训练"))
                .putString("trainingDetail", call.getString("trainingDetail", ""))
                .apply();
        TodayWidget.refresh(getContext());
        call.resolve();
    }

    @PluginMethod
    public void refresh(PluginCall call) {
        TodayWidget.refresh(getContext());
        call.resolve();
    }
}
