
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
    projection: {
      name: true,
      phones: true
    }
  });

  return result.contacts
    .filter(contact =>
      (contact.name?.display || "").toLowerCase()
        .includes(name.trim().toLowerCase())
    )
    .filter(contact => contact.phones?.length)
    .map(contact => ({
      displayName: contact.name.display,
      phoneNumbers: contact.phones.map(phone => ({
        value: phone.number
      }))
    }));
};

window.jarvisOpenWhatsApp = async function(url) {
  return await AppLauncher.openUrl({ url });
};
