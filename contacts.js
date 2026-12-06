
import { Contacts } from "@capacitor-community/contacts";
import { AppLauncher } from "@capacitor/app-launcher";
import { TextToSpeech } from "@capacitor-community/text-to-speech";
import { registerPlugin } from "@capacitor/core";

const JarvisScreenReader = registerPlugin("JarvisScreenReader");

window.jarvisReadScreen = async function() {
  return await JarvisScreenReader.readScreen();
};

const WHATSAPP_PACKAGE = "com.whatsapp";

window.jarvisFindContacts = async function(name) {
  let permission = await Contacts.checkPermissions();

  if (permission.contacts !== "granted") {
    permission = await Contacts.requestPermissions();
  }

  if (permission.contacts !== "granted") {
    throw new Error("Contacts permission denied");
  }

  const result = await Contacts.getContacts({
    projection: { name: true, phones: true }
  });

  return result.contacts
    .filter(c =>
      (c.name?.display || "")
        .toLowerCase()
        .includes(name.trim().toLowerCase())
    )
    .filter(c => c.phones?.length)
    .map(c => ({
      displayName: c.name.display,
      phoneNumbers: c.phones.map(p => ({
        value: p.number
      }))
    }));
};

window.jarvisOpenWhatsApp = async function(url) {
  try {
    const isMessageLink =
      typeof url === "string" &&
      url.startsWith("whatsapp://send?");

    // Opening WhatsApp itself uses its Android package name.
    // Opening a prepared message uses the WhatsApp URL scheme.
    const target = isMessageLink
      ? url
      : WHATSAPP_PACKAGE;

    const check = await AppLauncher.canOpenUrl({
      url: isMessageLink ? "whatsapp://send" : WHATSAPP_PACKAGE
    });

    if (!check.value) {
      throw new Error(
        "WhatsApp is not visible to JARVIS. Check installation and Android manifest queries."
      );
    }

    const result = await AppLauncher.openUrl({
      url: target
    });

    if (!result.completed) {
      throw new Error("Android did not complete the WhatsApp launch.");
    }

    return {
      success: true,
      target: target
    };

  } catch (error) {
    console.error("WhatsApp launch error:", error);
    throw error;
  }
};

window.jarvisSpeak = async function(text) {
  const value = String(text || "").trim();
  if (!value) return;

  const lang = /[\u0C80-\u0CFF]/.test(value) ? "kn-IN" : "en-IN";

  await TextToSpeech.stop();
  await TextToSpeech.speak({
    text: value,
    lang,
    rate: 0.95,
    pitch: 1.0,
    volume: 1.0,
    queueStrategy: 0
  });

  return { success: true, language: lang };
};

window.jarvisDialContact = async function(phoneNumber) {
  const number = String(phoneNumber || "").replace(/[^\d+]/g, "");

  if (!number || number.replace(/\D/g, "").length < 10) {
    throw new Error("Invalid phone number");
  }

  const result = await AppLauncher.openUrl({
    url: "tel:" + number
  });

  if (!result.completed) {
    throw new Error("Phone dialler did not open");
  }

  return { success: true };
};
