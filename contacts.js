import { Contacts } from "@capacitor-community/contacts";
import { AppLauncher } from "@capacitor/app-launcher";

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
      (c.name?.display || "").toLowerCase()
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
  const launchUrl = url === "whatsapp://send"
    ? "com.whatsapp"
    : url;

  const result = await AppLauncher.openUrl({
    url: launchUrl
  });

  if (!result.completed) {
    throw new Error("Android could not launch: " + launchUrl);
  }

  return result;
};
