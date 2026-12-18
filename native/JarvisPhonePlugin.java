package com.hemanth.jarvis;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "JarvisPhone")
public class JarvisPhonePlugin extends Plugin {

    @PluginMethod
    public void openDialer(PluginCall call) {
        String phoneNumber = call.getString("phoneNumber", "").trim();
        String digits = phoneNumber.replaceAll("\\D", "");

        if (digits.length() < 10 || digits.length() > 15) {
            call.reject("This contact has an invalid phone number.");
            return;
        }

        try {
            Intent intent = new Intent(
                Intent.ACTION_DIAL,
                Uri.fromParts("tel", phoneNumber, null)
            );
            getActivity().startActivity(intent);

            JSObject result = new JSObject();
            result.put("success", true);
            result.put("number", phoneNumber);
            call.resolve(result);
        } catch (ActivityNotFoundException | SecurityException error) {
            call.reject("Android could not open the phone dialler.", error);
        }
    }
}
