package com.hemanth.jarvis.next;

import android.Manifest;
import android.content.Intent;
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
            call.reject("Android blocked the microphone foreground service: " + error.getMessage());
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        String status = getContext()
                .getSharedPreferences("jarvis_always_on", android.content.Context.MODE_PRIVATE)
                .getString("status", "stopped");
        String keyword = getContext()
                .getSharedPreferences("jarvis_always_on", android.content.Context.MODE_PRIVATE)
                .getString("keyword", "");
        boolean enabled = getContext()
                .getSharedPreferences("jarvis_always_on", android.content.Context.MODE_PRIVATE)
                .getBoolean("enabled", false);
        JSObject result = new JSObject();
        result.put("status", status);
        result.put("keyword", keyword);
        result.put("enabled", enabled);
        call.resolve(result);
    }

    @PluginMethod
    public void clearWakeDetected(PluginCall call) {
        getContext().getSharedPreferences("jarvis_always_on", android.content.Context.MODE_PRIVATE)
                .edit().putString("status", "stopped").putBoolean("enabled", false).remove("keyword").apply();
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
