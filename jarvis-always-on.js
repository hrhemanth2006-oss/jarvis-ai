import { registerPlugin } from "@capacitor/core";

const JarvisAlwaysOn = registerPlugin("JarvisAlwaysOn");
window.JarvisAlwaysOn = JarvisAlwaysOn;

const JarvisVaultBridge = registerPlugin("JarvisVaultBridge");
window.JarvisVaultBridge = JarvisVaultBridge;

JarvisAlwaysOn.addListener("liveEvent", event => {
  window.dispatchEvent(new CustomEvent("jarvis-native-live-event", { detail: event }));
});
