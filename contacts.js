
import { Contacts } from "@capacitor/contacts";

window.jarvisFindContacts = async function(name) {
  const result = await Contacts.find({
    fields: ["displayName", "givenName", "familyName"],
    filter: name.trim(),
    multiple: true,
    desiredFields: ["displayName", "phoneNumbers"]
  });

  return result.contacts.filter(
    contact => contact.phoneNumbers?.length > 0
  );
};
