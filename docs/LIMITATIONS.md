# Limitations

## WhatsApp
- Unofficial protocol: accounts can be restricted or banned, and WhatsApp can change it at any time. Use a number you can afford to lose for publishing.
- A linked device cannot list followed channels; add each by its link. Following is done on the phone.
- Channel recent posts can be fetched. Older group and private-chat messages can only be requested from the phone, one batch at a time, after one message has been collected; this is untested on real WhatsApp. Bulk history is not downloaded.
- Contacts and chats appear only as WhatsApp syncs them to the linked device.
- Receiving normally sends a delivery receipt, so senders may see "delivered".
- Channel posting through Baileys has not been tried against real WhatsApp.

## Intelligence
- Without an AI provider, de-duplication compares links and wording, and only suggests a match when category and deadline agree. With a provider, a model also compares meaning and across languages; that has not been tried with a real model.
- Rule extraction reads common Arabic and English phrasing and misses other layouts. A date without a year is kept as text, not guessed.
- "Verified" means a person marked it. Nothing is checked against the organizer's site.
- Images are stored but their text is not read (no OCR).
- AI extraction has not been run against a real provider here (no key was entered).

## Operations
- One administrator, no user roles.
- Automatic start is optional, off by default; tried for crash restart, not yet across a reboot.
- The database is not encrypted at rest.
- Built and tested on macOS only.
