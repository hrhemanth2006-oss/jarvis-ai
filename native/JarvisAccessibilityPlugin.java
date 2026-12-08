package com.hemanth.jarvis;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "JarvisAccessibility")
public class JarvisAccessibilityPlugin extends Plugin {

    private PluginCall pendingCall;
    private BroadcastReceiver resultReceiver;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable timeoutRunnable;

    @PluginMethod
    public void scanScreen(PluginCall call) {
        if (pendingCall != null) {
            call.reject("A screen scan is already running.");
            return;
        }

        pendingCall = call;

        resultReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String screenText = intent.getStringExtra("screenText");

                JSObject result = new JSObject();
                result.put("screenText",
                    screenText == null ? "No readable text found" : screenText);

                finishScan(result);
            }
        };

        IntentFilter filter = new IntentFilter(
            JarvisAccessibilityService.ACTION_RESULT
        );

        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(
                resultReceiver,
                filter,
                Context.RECEIVER_NOT_EXPORTED
            );
        } else {
            getContext().registerReceiver(resultReceiver, filter);
        }

        timeoutRunnable = () -> {
            JSObject result = new JSObject();
            result.put("screenText", "Screen scan timed out. Check Accessibility permission.");
            finishScan(result);
        };

        handler.postDelayed(timeoutRunnable, 8000);

        Intent scanIntent = new Intent(
            JarvisAccessibilityService.ACTION_SCAN
        );
        scanIntent.setPackage(getContext().getPackageName());
        getContext().sendBroadcast(scanIntent);
    }

    private void finishScan(JSObject result) {
        if (pendingCall == null) return;

        if (timeoutRunnable != null) {
            handler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }

        if (resultReceiver != null) {
            try {
                getContext().unregisterReceiver(resultReceiver);
            } catch (Exception ignored) {
            }
            resultReceiver = null;
        }

        PluginCall call = pendingCall;
        pendingCall = null;
        call.resolve(result);
    }
                           }
