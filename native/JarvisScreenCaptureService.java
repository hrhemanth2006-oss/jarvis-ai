
package com.hemanth.jarvis;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.PixelFormat;
import android.graphics.Bitmap;
import android.graphics.Color;
import java.nio.ByteBuffer;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;

import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

public class JarvisScreenCaptureService extends Service {

    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread handlerThread;
    private boolean finished = false;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        finished = false;
        if (intent == null) {
            finishWithResult("Unable to start screen capture");
            return START_NOT_STICKY;
        }

        createNotificationChannel();

        Notification notification = new Notification.Builder(this, "jarvis_screen")
            .setContentTitle("JARVIS Screen Reader")
            .setContentText("Reading one screen capture")
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .build();

        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(1001, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(1001, notification);
        }

        int resultCode = intent.getIntExtra("resultCode", 0);
        Intent resultData = intent.getParcelableExtra("resultData");

        if (resultData == null) {
            finishWithResult("Screen permission data missing");
            return START_NOT_STICKY;
        }

        try {
            MediaProjectionManager manager =
                (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);

            projection = manager.getMediaProjection(resultCode, resultData);

            handlerThread = new HandlerThread("JarvisScreenOCR");
            handlerThread.start();
            Handler handler = new Handler(handlerThread.getLooper());

            android.util.DisplayMetrics metrics = getResources().getDisplayMetrics();
            int width = metrics.widthPixels;
            int height = metrics.heightPixels;
            int density = metrics.densityDpi;

            imageReader = ImageReader.newInstance(
                width, height, PixelFormat.RGBA_8888, 2
            );

            projection.registerCallback(new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    cleanup();
                }
            }, handler);

            virtualDisplay = projection.createVirtualDisplay(
                "JARVIS-OneShot",
                width,
                height,
                density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(),
                null,
                handler
            );

            handler.postDelayed(this::runOCR, 5000);

        } catch (Exception error) {
            finishWithResult("Screen capture failed: " + error.getMessage());
        }

        return START_NOT_STICKY;
    }

    private void runOCR() {
        Image image = null;

        try {
            if (imageReader == null || finished) {
                finishWithResult("Screen image unavailable");
                return;
            }

            image = imageReader.acquireLatestImage();

            if (image == null) {
                finishWithResult("Could not capture screen image");
                return;
            }

            Image.Plane plane = image.getPlanes()[0];
ByteBuffer buffer = plane.getBuffer();

int width = image.getWidth();
int height = image.getHeight();
int pixelStride = plane.getPixelStride();
int rowStride = plane.getRowStride();

byte[] bytes = new byte[buffer.remaining()];
buffer.get(bytes);

int[] pixels = new int[width * height];

for (int y = 0; y < height; y++) {
    for (int x = 0; x < width; x++) {
        int index = y * rowStride + x * pixelStride;

        int r = bytes[index] & 0xff;
        int g = bytes[index + 1] & 0xff;
        int b = bytes[index + 2] & 0xff;
        int a = bytes[index + 3] & 0xff;

        pixels[y * width + x] = Color.argb(a, r, g, b);
    }
}

Bitmap bitmap = Bitmap.createBitmap(
    pixels, width, height, Bitmap.Config.ARGB_8888
);

image.close();
image = null;

InputImage inputImage = InputImage.fromBitmap(bitmap, 0);

            Image capturedImage = image;

            TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
                .process(inputImage)
                .addOnSuccessListener(result -> {
                    String text = result.getText();
                    capturedImage.close();

                    if (text == null || text.trim().isEmpty()) {
                        finishWithResult("No readable text found on screen");
                    } else {
                        finishWithResult(text);
                    }
                })
                .addOnFailureListener(error -> {
                    capturedImage.close();
                    finishWithResult("OCR failed: " + error.getMessage());
                });

            image = null;

        } catch (Exception error) {
            finishWithResult("OCR error: " + error.getMessage());
        } finally {
            if (image != null) image.close();
        }
    }

    private void finishWithResult(String text) {
        if (finished) return;
        finished = true;

        Intent result = new Intent("com.hemanth.jarvis.SCREEN_OCR_RESULT");
        result.setPackage(getPackageName());
        result.putExtra("screenText", text);
        sendBroadcast(result);

        cleanup();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                "jarvis_screen",
                "JARVIS Screen Reader",
                NotificationManager.IMPORTANCE_LOW
            );
            getSystemService(NotificationManager.class)
                .createNotificationChannel(channel);
        }
    }

    private void cleanup() {
        if (virtualDisplay != null) {
            virtualDisplay.release();
            virtualDisplay = null;
        }

        if (imageReader != null) {
            imageReader.close();
            imageReader = null;
        }

        if (projection != null) {
            MediaProjection oldProjection = projection;
            projection = null;
            oldProjection.stop();
        }

        stopForeground(true);
        stopSelf();

        if (handlerThread != null) {
            handlerThread.quitSafely();
            handlerThread = null;
        }
    }

    @Override
    public void onDestroy() {
        cleanup();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
