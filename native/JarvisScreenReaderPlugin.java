
package com.hemanth.jarvis;

import android.content.Intent;
import android.media.projection.MediaProjectionManager;

import com.getcapacitor.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "JarvisScreenReader")
public class JarvisScreenReaderPlugin extends Plugin {

    @PluginMethod
    public void readScreen(PluginCall call) {
        MediaProjectionManager manager =
            (MediaProjectionManager) getContext()
                .getSystemService(getContext().MEDIA_PROJECTION_SERVICE);

        if (manager == null) {
            call.reject("Screen capture is not available");
            return;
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
        if (call == null) return;

        if (result.getResultCode() != android.app.Activity.RESULT_OK
                || result.getData() == null) {
            call.reject("Screen capture permission denied");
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
            call.reject("Permission granted; capture service integration is next");
        } catch (Exception error) {
            call.reject("Could not start screen capture service: " +
                error.getMessage());
        }
    }
}
