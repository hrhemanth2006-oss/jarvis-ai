package com.hemanth.jarvis.next;

import android.Manifest;
import android.content.Intent;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "JarvisAlwaysOn",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class JarvisAlwaysOnPlugin extends Plugin {
    private BroadcastReceiver liveEventReceiver;

    @Override
    public void load() {
        super.load();
        liveEventReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                JSObject payload = new JSObject();
                payload.put("type", intent.getStringExtra("type"));
                payload.put("value", intent.getStringExtra("value"));
                notifyListeners("liveEvent", payload);
            }
        };
        IntentFilter filter = new IntentFilter("com.hemanth.jarvis.next.GEMINI_LIVE_EVENT");
        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(liveEventReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(liveEventReceiver, filter);
        }
    }

    @Override
    public void handleOnDestroy() {
        if (liveEventReceiver != null) {
            try { getContext().unregisterReceiver(liveEventReceiver); } catch (IllegalArgumentException ignored) {}
            liveEventReceiver = null;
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
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Microphone permission was not granted.");
            return;
        }
        startService(call);
    }

    private void startService(PluginCall call) {
        Intent intent = new Intent(getContext(), JarvisWakeWordService.class);
        intent.setAction(JarvisWakeWordService.ACTION_START);
        // Publish the requested transition before Android schedules onStartCommand.
        // This prevents a stale stopped/disabled poll from cancelling the WebView switch.
        android.content.SharedPreferences preferences = getContext()
                .getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE);
        preferences.edit().putString("status", "starting").putString("error_message", "")
                .putBoolean("enabled", true).putInt("owner_pid", android.os.Process.myPid()).apply();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ContextCompat.startForegroundService(getContext(), intent);
            } else {
                getContext().startService(intent);
            }
            JSObject result = new JSObject();
            result.put("requested", true);
            result.put("status", "starting");
            call.resolve(result);
        } catch (RuntimeException error) {
            preferences.edit().putString("status", "error").putBoolean("enabled", false).apply();
            call.reject("Android blocked the microphone foreground service: " + error.getMessage());
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        android.content.SharedPreferences preferences = getContext()
                .getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE);
        String status = preferences.getString("status", "stopped");
        String keyword = preferences.getString("keyword", "");
        String errorMessage = preferences.getString("error_message", "");
        String statusMessage = preferences.getString("status_message", "");
        String lastError = preferences.getString("last_error", "");
        boolean enabled = preferences.getBoolean("enabled", false);
        int ownerPid = preferences.getInt("owner_pid", -1);
        // Capacitor and the foreground service share one process. A PID mismatch
        // proves that the persisted listening state belongs to a dead app process.
        if (enabled && ownerPid > 0 && ownerPid != android.os.Process.myPid()) {
            status = "stopped";
        }
        JSObject result = new JSObject();
        result.put("status", status);
        result.put("keyword", keyword);
        result.put("errorMessage", errorMessage);
        result.put("statusMessage", statusMessage);
        result.put("lastError", lastError);
        result.put("audioRms", preferences.getFloat("wake_audio_rms", 0f));
        result.put("audioPeak", preferences.getInt("wake_audio_peak", 0));
        long audioAt = preferences.getLong("wake_audio_at", 0L);
        result.put("audioAgeMs", audioAt > 0L ? Math.max(0L, System.currentTimeMillis() - audioAt) : -1L);
        result.put("audioSamples", preferences.getLong("wake_audio_samples", 0L));
        result.put("pcmChunks", preferences.getLong("wake_pcm_chunks", 0L));
        result.put("kwsDecodeCalls", preferences.getLong("kws_decode_calls", 0L));
        result.put("kwsThreshold", preferences.getFloat("kws_threshold", 0.25f));
        result.put("enabled", enabled);
        call.resolve(result);
    }

    @PluginMethod
    public void clearWakeDetected(PluginCall call) {
        getContext().getSharedPreferences("jarvis_always_on", android.content.Context.MODE_PRIVATE)
                .edit().putString("status", "handoff").putBoolean("enabled", true).remove("keyword").apply();
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Intent intent = new Intent(getContext(), JarvisWakeWordService.class);
        intent.setAction(JarvisWakeWordService.ACTION_STOP);
        getContext().startService(intent);
        JSObject result = new JSObject();
        result.put("requested", true);
        result.put("status", "stopping");
        call.resolve(result);
    }
}
