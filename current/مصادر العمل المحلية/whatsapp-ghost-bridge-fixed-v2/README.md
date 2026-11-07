# whatsapp-ghost-bridge — Group starter

Starter project for a WhatsApp account you control, using Go, whatsmeow and SQLite.

## Included
- QR login rendered in the terminal.
- Persistent whatsmeow session in `whatsapp.db`.
- Sync and list groups the linked account has joined.
- List participant JIDs and admin flags for a group.
- Receive group text/extended-text messages and save message metadata/text in SQLite.
- Send a text message to a group JID selected by the operator.
- Deduplicate stored messages by group JID + message ID.
- Ctrl+C handling and SQLite busy timeout.

## Run on macOS
Install Go and Xcode Command Line Tools if they are not already installed. From this directory:

```bash
go mod tidy
gofmt -w main.go
go build -o ghost-bridge .
./ghost-bridge
```

On first run, scan the terminal QR using WhatsApp > Linked devices. Treat the QR and `whatsapp.db` as sensitive; never post or share them.

## Commands
- `groups` — sync and list joined groups
- `sync` — sync group list to SQLite
- `members <group-jid>` — list participant identifiers and admin flags
- `send <group-jid> <message>` — send one text message to a chosen group
- `quit` — exit

A group JID commonly ends in `@g.us`; copy it from `groups` output.

## Limitations and privacy
- WhatsApp may expose a participant using a LID instead of a phone-number JID. The program prints only the identifier supplied by WhatsApp and does not guess or scrape unavailable phone numbers.
- Non-text messages are stored as metadata with an empty body; media is not automatically downloaded.
- Admin actions (rename, add/remove/promote/demote participants, leave group) are not implemented in this starter.
- This uses an unofficial WhatsApp Web protocol library; compatibility and API signatures may change. Verify with the version resolved by `go mod tidy`.
- `whatsapp.db` contains linked-device session credentials. Keep it private and do not commit it to source control.

## Database tables
- `wa_groups`
- `group_messages`
- whatsmeow's own session tables in the same SQLite database
