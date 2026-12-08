package com.hemanth.jarvis;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(JarvisScreenReaderPlugin.class);
        registerPlugin(JarvisAccessibilityPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
