package dev.codexmobile.remote;

import android.content.Context;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "TodayWidget")
public final class TodayWidgetPlugin extends Plugin {
    @PluginMethod
    public void updateTraining(PluginCall call) {
        getContext().getSharedPreferences(TodayWidget.STORE, Context.MODE_PRIVATE).edit()
                .putString("day", call.getString("day", "")).putString("nextDay", call.getString("nextDay", ""))
                .putString("today", call.getString("today", "打开健身")).putString("next", call.getString("next", "打开健身"))
                .putString("later", call.getString("later", "打开健身")).putBoolean("active", Boolean.TRUE.equals(call.getBoolean("active")))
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
