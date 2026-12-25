# Limitations

## WhatsApp
- Unofficial protocol: accounts can be restricted or banned, and WhatsApp can change it at any time. Use a number you can afford to lose for publishing.
- A linked device cannot list followed channels; add each by its link. Following is done on the phone.
- History import works for channel recent posts only. Group and private-chat history is not downloaded.
- Contacts and chats appear only as WhatsApp syncs them to the linked device.
- Receiving normally sends a delivery receipt, so senders may see "delivered".
- Channel posting through Baileys has not been tried against real WhatsApp.

## Intelligence
- De-duplication compares links and wording. It is not semantic: the same opportunity rewritten from scratch, or translated, can appear twice. Use Merge.
- Rule extraction reads common Arabic and English phrasing and misses other layouts. A date without a year is kept as text, not guessed.
- "Verified" means a person marked it. Nothing is checked against the organizer's site.
- Images are stored but their text is not read (no OCR).
- AI extraction has not been run against a real provider here (no key was entered).

## Operations
- One administrator, no user roles.
- No automatic start after reboot.
- The database is not encrypted at rest.
- Built and tested on macOS only.
