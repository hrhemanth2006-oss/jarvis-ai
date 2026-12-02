
import { Contacts } from "@capacitor/contacts";

window.jarvisFindContacts = async function(name) {
  const query = String(name || "").trim();

  if (!query) {
    throw new Error("Please provide a contact name.");
  }

  const result = await Contacts.find({
    fields: ["displayName", "givenName", "familyName", "name"],
    filter: query,
    multiple: true,
    desiredFields: ["displayName", "name", "phoneNumbers"]
  });

  return result.contacts.filter(
    contact => contact.phoneNumbers &&
               contact.phoneNumbers.length > 0
  );
};
