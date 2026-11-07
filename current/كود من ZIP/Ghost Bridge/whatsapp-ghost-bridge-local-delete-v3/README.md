# whatsapp-ghost-bridge — Secure v2

Go + whatsmeow + SQLite starter for a WhatsApp account you control. This version adds authenticated AES-256-GCM encryption at rest for message bodies, migration of legacy plaintext message rows, and explicit local-record inspection/deletion commands.

## Security behavior
- New message bodies are encrypted before insertion into `group_messages.body` using AES-256-GCM.
- The stored envelope is version-prefixed (`enc:v1:`) and includes a fresh random nonce.
- Authentication tags detect modified ciphertext; wrong keys fail decryption.
- Existing plaintext rows in the application `group_messages` table are encrypted in-place on startup.
- Message metadata (group JID, message ID, sender JID, message type, timestamps) remains visible in SQLite.
- `purge-local <group-jid>` deletes rows from this application's `group_messages` table only. It does not delete WhatsApp messages or data on other devices.
- WhatsApp's own linked-device/session tables share `whatsapp.db`; protect the whole database file.

## First run and key handling
Install Go 1.24+ and Xcode Command Line Tools on macOS. Then:

```bash
go mod tidy
go test ./...
go build -o ghost-bridge .
```

If `WHATSAPP_BRIDGE_DATA_KEY` is absent, the program generates a 32-byte key, prints it once, and exits only after continuing startup. **Copy and store the key securely before relying on the encrypted database.** For a persistent setup, restart with the same key set:

```bash
export WHATSAPP_BRIDGE_DATA_KEY='PASTE_THE_BASE64_KEY_HERE'
./ghost-bridge
```

Generate a key yourself instead:

```bash
openssl rand -base64 32
export WHATSAPP_BRIDGE_DATA_KEY='the-output-from-openssl'
```

Never commit the key, share it, put it in screenshots, or send it to anyone. If the key is lost, encrypted message bodies cannot be recovered. Back up the database and key separately. Avoid copying the key into shell history on shared systems.

## Run
```bash
go mod tidy
go test ./...
go build -o ghost-bridge .
./ghost-bridge
```

On first WhatsApp link, scan the QR using WhatsApp > Linked devices. Treat the QR and `whatsapp.db` as sensitive.

## Commands
- `groups` — sync and list joined groups
- `sync` — sync group list to SQLite
- `members <group-jid>` — list participant identifiers and admin flags
- `send <group-jid> <message>` — send a text message to a selected group
- `inspect <group-jid> <message-id>` — decrypt and display one stored message body locally
- `purge-message <group-jid> <message-id>` — delete one message record from this application's local SQLite table only
- `purge-local <group-jid>` — delete local application message records for one group
- `quit` — exit

A group JID commonly ends in `@g.us`; use a value shown by `groups`.

## Limits and cautions
- This does not intercept WhatsApp network traffic or bypass WhatsApp end-to-end encryption. It handles events delivered to this linked device.
- `purge-message` and `purge-local` delete only this project's SQLite records; they do not erase message history from the WhatsApp mobile app or other linked devices. The current whatsmeow integration does not expose a documented, supported delete-for-me helper.
- The app uses an unofficial WhatsApp Web protocol library; compatibility and API signatures can change.
- AES-GCM protects message body confidentiality and integrity at rest. It does not encrypt metadata, secure the host against malware, or replace full-disk encryption.
- The application stores the key in process memory; environment variables are a convenient demo mechanism, not a production key-management system.
- Legacy database WAL files/backups may retain old plaintext pages until checkpointing or cleanup. For high-assurance migration, stop the app, back up first, and handle SQLite WAL/backups carefully. Deleting rows alone is not guaranteed forensic erasure.
