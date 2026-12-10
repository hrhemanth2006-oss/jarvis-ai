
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
  const requested = String(name || "").trim();
  if (!requested) throw new Error("Say the contact name after call.");

  const normalize = value => String(value || "")
    .toLocaleLowerCase()
    .normalize("NFKC")
    .replace(/[^\\p{L}\\p{N}]/gu, "");

  let permission;
  try {
    permission = await Contacts.checkPermissions();
    if (permission?.contacts !== "granted") {
      permission = await Contacts.requestPermissions();
    }
  } catch (error) {
    throw new Error("Could not request Contacts permission: " + (error?.message || String(error)));
  }

  if (permission?.contacts !== "granted") {
    throw new Error("Contacts permission denied. Allow Contacts permission in Android Settings.");
  }

  let result;
  try {
    result = await Contacts.getContacts({
      projection: { name: true, phones: true }
    });
  } catch (error) {
    throw new Error("Android could not read contacts: " + (error?.message || String(error)));
  }

  const query = normalize(requested);
  const contacts = Array.isArray(result?.contacts) ? result.contacts : [];
  return contacts
    .map(contact => {
      const displayName = String(contact?.name?.display || "").trim();
      const phoneNumbers = (Array.isArray(contact?.phones) ? contact.phones : [])
        .map(phone => String(phone?.number || "").trim())
        .filter(number => number.replace(/\\D/g, "").length >= 7)
        .map(number => ({ value: number }));
      return { displayName, phoneNumbers };
    })
    .filter(contact =>
      contact.displayName &&
      contact.phoneNumbers.length &&
      normalize(contact.displayName).includes(query)
    );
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
  const number = String(phoneNumber || "").trim().replace(/[^\\d+]/g, "");
  const digits = number.replace(/\\D/g, "");

  if (!number || digits.length < 10 || digits.length > 15) {
    throw new Error("This contact has an invalid phone number.");
  }

  try {
    const result = await AppLauncher.openUrl({ url: "tel:" + number });
    if (result && result.completed === false) {
      throw new Error("Android did not open the phone dialler.");
    }
    return { success: true, number };
  } catch (error) {
    throw new Error("Could not open the phone dialler: " + (error?.message || String(error)));
  }
};
