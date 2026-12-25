# APEX Opportunity Intelligence

A local platform that collects opportunities from WhatsApp sources you authorize, extracts and de-duplicates them, puts them through review, and publishes approved ones to destinations you allow. Arabic (RTL) and English.

It is an independent copy of `apex-whatsapp-collector` with its own Git history, database, sessions, logs and port. It never reads or writes that project's WhatsApp session.

> WhatsApp has no official API for a personal account to read groups or channels. This uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial client. Using it can get a number restricted or banned. See [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Setup

Needs Node 22.13 or later.

```bash
npm ci
npm run build
npm start
```

Open http://127.0.0.1:4817, set an administrator password, then **WhatsApp Accounts → Add account** and scan the QR code from your phone (Linked devices → Link a device). Link a new device; do not move the old collector's session.

## Commands

| Command | Does |
|---|---|
| `npm start` | start in the background |
| `npm stop` | stop |
| `npm restart` | restart |
| `npm run status` | pid, memory, CPU, data folder |
| `npm run logs` | last 40 log lines |
| `npm run backup` | copy the database to `backups/` |
| `npm run restore -- <file>` | restore (server stopped) |
| `npm run import -- <messages.json>` | read a Phase 1 collector export (server stopped) |
| `npm run reset-password` | clear the administrator password |
| `npm run autostart status` | is automatic start on? |
| `npm run autostart enable` | start at login and after a crash (macOS LaunchAgent) |
| `npm run autostart disable` | remove it and stop |
| `npm test` | unit and integration tests |
| `npm run e2e` | browser test in Google Chrome (simulated WhatsApp) |

Automatic start is off until you enable it. `npm run autostart print` shows the file it would write.

| Variable | Default | |
|---|---|---|
| `APEX_HOME` | `~/.apex-opportunity-intelligence` | data folder |
| `APEX_PORT` | `4817` | listens on 127.0.0.1 only |
| `APEX_PROVIDER=fake` | | simulated WhatsApp, for testing |
| `APEX_KEY_FILE` | | keep the encryption key in a file, not the Keychain |

## Using it

1. Add an account and give it a role: collect, publish, or both.
2. Add sources: a group the account is in, a channel link, or a phone number whose chat you want collected. Adding one sends it nothing.
3. Review what was extracted, correct it, approve or reject.
4. Add destinations, preview the message, queue it.
5. Publishing starts **stopped**. Release the emergency stop when you are ready.

Documents: [architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [database and backup](docs/DATABASE.md) · [limitations](docs/LIMITATIONS.md) · [acceptance report](docs/ACCEPTANCE.md) · [first test report](docs/TEST-REPORT.md) · [screenshots](docs/screenshots)
