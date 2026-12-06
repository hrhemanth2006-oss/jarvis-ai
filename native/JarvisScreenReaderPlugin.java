package com.hemanth.jarvis;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "JarvisScreenReader")
public class JarvisScreenReaderPlugin extends Plugin {

    @PluginMethod
    public void checkReady(PluginCall call) {
        JSObject result = new JSObject();
        result.put("ready", true);
        result.put("message", "JARVIS Screen Reader plugin loaded");
        call.resolve(result);
    }
}
