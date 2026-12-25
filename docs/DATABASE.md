# Database and backup

Data folder `~/.apex-opportunity-intelligence`: `data/platform.db`, `media/`, `backups/`, `logs/server.log`.

Tables: `accounts`, `auth_state` (encrypted), `connection_events`, `sources`, `contacts`, `messages` (original text, unique per chat and message id), `opportunities`, `attributions` (every sighting of an opportunity), `duplicate_suggestions`, `history`, `destinations`, `jobs`, `rules`, `audit`, `settings`, `counters`, `admin`, `web_sessions`.

## Backup and restore
A database backup is taken daily and on demand (`npm run backup`, or System Health).

```bash
npm stop
npm run restore -- ~/.apex-opportunity-intelligence/backups/<file>.db
npm start
```

Restore keeps the previous database next to it as `platform.db.before-restore`.

Backups do **not** include `media/`; copy that folder separately. WhatsApp sessions in a backup can only be opened with the same encryption key (macOS Keychain item `apex-opportunity-intelligence`); on another machine, link the accounts again.
