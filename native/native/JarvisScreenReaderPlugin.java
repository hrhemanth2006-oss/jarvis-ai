
package com.hemanth.jarvis;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.projection.MediaProjectionManager;
import android.os.Build;

import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "JarvisScreenReader")
public class JarvisScreenReaderPlugin extends Plugin {

    private PluginCall pendingCall;
    private BroadcastReceiver resultReceiver;

    @PluginMethod
    public void readScreen(PluginCall call) {
        if (pendingCall != null) {
            call.reject("Screen reading is already running");
            return;
        }

        MediaProjectionManager manager =
            (MediaProjectionManager) getContext()
                .getSystemService(Context.MEDIA_PROJECTION_SERVICE);

        if (manager == null) {
            call.reject("Screen capture is not available");
            return;
        }

        pendingCall = call;
        call.setKeepAlive(true);

        IntentFilter filter =
            new IntentFilter("com.hemanth.jarvis.SCREEN_OCR_RESULT");

        resultReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String text = intent.getStringExtra("screenText");
                PluginCall activeCall = pendingCall;
                pendingCall = null;

                if (resultReceiver != null) {
                    try {
                        getContext().unregisterReceiver(resultReceiver);
                    } catch (Exception ignored) {}
                    resultReceiver = null;
                }

                if (activeCall != null) {
                    JSObject result = new JSObject();
                    result.put("text", text == null ? "" : text);
                    activeCall.resolve(result);
                }
            }
        };

        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(
                resultReceiver, filter, Context.RECEIVER_NOT_EXPORTED
            );
        } else {
            getContext().registerReceiver(resultReceiver, filter);
        }

        startActivityForResult(
            call,
            manager.createScreenCaptureIntent(),
            "screenCapturePermissionResult"
        );
    }

    @ActivityCallback
    private void screenCapturePermissionResult(
        PluginCall call,
        ActivityResult result
    ) {
        if (pendingCall == null) return;

        if (result.getResultCode() != android.app.Activity.RESULT_OK
                || result.getData() == null) {
            rejectPending("Screen capture permission denied");
            return;
        }

        Intent serviceIntent = new Intent(
            getContext(),
            JarvisScreenCaptureService.class
        );

        serviceIntent.putExtra("resultCode", result.getResultCode());
        serviceIntent.putExtra("resultData", result.getData());

        try {
            getContext().startForegroundService(serviceIntent);
        } catch (Exception error) {
            rejectPending("Could not start screen capture: " +
                error.getMessage());
        }
    }

    private void rejectPending(String message) {
        PluginCall activeCall = pendingCall;
        pendingCall = null;

        if (resultReceiver != null) {
            try {
                getContext().unregisterReceiver(resultReceiver);
            } catch (Exception ignored) {}
            resultReceiver = null;
        }

        if (activeCall != null) {
            activeCall.reject(message);
        }
    }

    @Override
    protected void handleOnDestroy() {
        rejectPending("JARVIS screen reader closed");
        super.handleOnDestroy();
    }
                  }
