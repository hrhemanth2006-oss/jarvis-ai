package com.hemanth.jarvis;

import android.accessibilityservice.AccessibilityService;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

public class JarvisAccessibilityService extends AccessibilityService {

    public static final String ACTION_SCAN =
        "com.hemanth.jarvis.ACCESSIBILITY_SCAN";

    public static final String ACTION_RESULT =
        "com.hemanth.jarvis.ACCESSIBILITY_RESULT";

    private boolean receiverRegistered = false;

    private final BroadcastReceiver scanReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            scanCurrentScreen();
        }
    };

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();

        IntentFilter filter = new IntentFilter(ACTION_SCAN);

        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(
                scanReceiver,
                filter,
                Context.RECEIVER_NOT_EXPORTED
            );
        } else {
            registerReceiver(scanReceiver, filter);
        }

        receiverRegistered = true;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Screen content is read only after an explicit Scan request.
    }

    private void scanCurrentScreen() {
        AccessibilityNodeInfo root = getRootInActiveWindow();

        StringBuilder output = new StringBuilder();

        if (root != null) {
            collectText(root, output);
            root.recycle();
        }

        Intent result = new Intent(ACTION_RESULT);
        result.setPackage(getPackageName());
        result.putExtra(
            "screenText",
            output.length() == 0
                ? "No readable text found"
                : output.toString()
        );

        sendBroadcast(result);
    }

    private void collectText(
        AccessibilityNodeInfo node,
        StringBuilder output
    ) {
        if (node == null || output.length() >= 10000) return;

        CharSequence text = node.getText();
        CharSequence description = node.getContentDescription();

        if (text != null && text.length() > 0) {
            output.append(text).append('\n');
        } else if (description != null && description.length() > 0) {
            output.append(description).append('\n');
        }

        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null) {
                collectText(child, output);
                child.recycle();
            }
        }
    }

    @Override
    public void onInterrupt() {
        // No continuous operation to interrupt.
    }

    @Override
    public void onDestroy() {
        if (receiverRegistered) {
            unregisterReceiver(scanReceiver);
            receiverRegistered = false;
        }
        super.onDestroy();
    }
            }
