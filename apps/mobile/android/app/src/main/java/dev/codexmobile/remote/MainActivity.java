package dev.codexmobile.remote;

import android.content.Context;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureTokenPlugin.class);
        registerPlugin(EmqxPlugin.class);
        registerPlugin(CodexBackgroundPlugin.class);
        registerPlugin(CodexFileTransferPlugin.class);
        registerPlugin(DeviceClipboardPlugin.class);
        registerPlugin(InteractionFeedbackPlugin.class);
        registerPlugin(MotionPowerPlugin.class);
        registerPlugin(LanDiscoveryPlugin.class);
        registerPlugin(DefaultNetworkPlugin.class);
        registerPlugin(CrossNetworkReaderPlugin.class);
        registerPlugin(AntigravityRemotePlugin.class);
        registerPlugin(CompanionUpdatePlugin.class);
        registerPlugin(TodoDailyRemindersPlugin.class);
        registerPlugin(PrivateJournalPlugin.class);
        registerPlugin(TrainingBackupPlugin.class);
        registerPlugin(TodayWidgetPlugin.class);
        super.onCreate(savedInstanceState);
        var webView = getBridge().getWebView();
        LaunchAppearance launch = LaunchAppearance.load(this);
        launch.paint(this, webView);
        // Capacitor posts its default SystemBars style during super.onCreate.
        getBridge().executeOnMainThread(() -> launch.paint(this, webView));
        // Keep app chrome in the viewport. Android's accessibility magnification is independent.
        webView.getSettings().setSupportZoom(false);
        webView.setWebChromeClient(new MultiFileChromeClient(getBridge()));
        Context app = getApplicationContext();
        TodoDailyAlarmReceiver.restoreMissingOnLaunch(app);
        new Thread(() -> CompanionUpdatePlugin.clearInstalledArchives(app), "companion-update-cleanup").start();
    }

    @Override
    public void onResume() {
        super.onResume();
        TodoDailyAlarmReceiver.syncPermissions(getApplicationContext());
    }
}
