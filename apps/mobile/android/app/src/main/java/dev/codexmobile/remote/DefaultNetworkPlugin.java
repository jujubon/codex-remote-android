package dev.codexmobile.remote;

import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "DefaultNetwork")
public class DefaultNetworkPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable publish = () -> notifyListeners("changed", snapshot());
    private ConnectivityManager connectivity;
    private boolean watching;
    private final ConnectivityManager.NetworkCallback callback = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { scheduleSnapshot(); }
        @Override public void onLost(Network network) { scheduleSnapshot(); }
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) { scheduleSnapshot(); }
    };

    @Override public void load() {
        connectivity = getContext().getSystemService(ConnectivityManager.class);
        if (connectivity != null) {
            connectivity.registerDefaultNetworkCallback(callback);
            watching = true;
        }
    }

    private void scheduleSnapshot() {
        main.removeCallbacks(publish);
        main.postDelayed(publish, 250);
    }

    @PluginMethod public void getCurrent(PluginCall call) { call.resolve(snapshot()); }

    private JSObject snapshot() {
        Network network = connectivity == null ? null : connectivity.getActiveNetwork();
        NetworkCapabilities info = network == null ? null : connectivity.getNetworkCapabilities(network);
        boolean cellular = info != null && info.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                && !info.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                && !info.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
        JSObject result = new JSObject();
        result.put("id", network == null ? "" : Integer.toString(network.hashCode()));
        result.put("cellular", cellular);
        return result;
    }

    @Override protected void handleOnDestroy() {
        if (watching) connectivity.unregisterNetworkCallback(callback);
        main.removeCallbacks(publish);
    }
}
