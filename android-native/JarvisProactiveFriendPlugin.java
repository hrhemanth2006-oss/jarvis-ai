package com.hemanth.jarvis.next;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Owns the visible user-controlled ON/OFF boundary for native Proactive Friend Mode.
 * The microphone foreground service is started only from an explicit foreground UI action.
 */
@CapacitorPlugin(
    name = "JarvisProactiveFriend",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public final class JarvisProactiveFriendPlugin extends Plugin {
    private BroadcastReceiver eventReceiver;

    @Override
    public void load() {
        super.load();
        eventReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null) return;
                JSObject payload = new JSObject();
                String type = intent.getStringExtra("type");
                if (type != null) {
                    payload.put("type", type);
                    payload.put("value", intent.getStringExtra("value") == null ? "" : intent.getStringExtra("value"));
                    notifyListeners("liveEvent", payload);
                    return;
                }
                String status = intent.getStringExtra(JarvisProactiveFriendService.EXTRA_STATUS);
                payload.put("status", status == null ? "unknown" : status);
                notifyListeners("status", payload);
            }
        };
        IntentFilter filter = new IntentFilter();
        filter.addAction(JarvisProactiveFriendService.ACTION_STATUS);
        filter.addAction("com.hemanth.jarvis.next.GEMINI_LIVE_EVENT");
        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(eventReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(eventReceiver, filter);
        }
    }

    @Override
    public void handleOnDestroy() {
        if (eventReceiver != null) {
            try { getContext().unregisterReceiver(eventReceiver); }
            catch (IllegalArgumentException ignored) { }
            eventReceiver = null;
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    public void microphonePermissionCallback(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("Microphone permission was not granted.");
            return;
        }
        startService(call);
    }

    private void startService(PluginCall call) {
        Intent intent = new Intent(getContext(), JarvisProactiveFriendService.class);
        intent.setAction(JarvisProactiveFriendService.ACTION_START);
        try {
            ContextCompat.startForegroundService(getContext(), intent);
            JSObject result = new JSObject();
            result.put("requested", true);
            result.put("status", "starting");
            call.resolve(result);
        } catch (RuntimeException error) {
            call.reject("Android blocked the microphone foreground service: " + error.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
            .edit().putBoolean("enabled", false).putString("status", "stopping").apply();
        Intent intent = new Intent(getContext(), JarvisProactiveFriendService.class);
        intent.setAction(JarvisProactiveFriendService.ACTION_STOP);
        try {
            getContext().startService(intent);
            JSObject result = new JSObject();
            result.put("requested", true);
            result.put("status", "stopping");
            call.resolve(result);
        } catch (RuntimeException error) {
            call.reject("Could not stop JARVIS Proactive Friend Mode: " + error.getMessage());
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        android.content.SharedPreferences preferences = getContext()
            .getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE);
        JSObject result = new JSObject();
        result.put("status", preferences.getString("status", "stopped"));
        result.put("enabled", preferences.getBoolean("enabled", false));
        result.put("errorMessage", preferences.getString("error_message", ""));
        result.put("lastError", preferences.getString("last_error", ""));
        call.resolve(result);
    }
}
