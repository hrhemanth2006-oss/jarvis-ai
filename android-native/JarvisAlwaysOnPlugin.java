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
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "JarvisAlwaysOn")
public class JarvisAlwaysOnPlugin extends Plugin {
    @PluginMethod
    public void start(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("Microphone permission is required before enabling Always Listening.");
            return;
        }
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
