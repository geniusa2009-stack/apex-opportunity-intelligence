# apex-whatsapp-collector

Local, collection-only WhatsApp ingestion for allowlisted channels, groups and
approved senders. Built on apex-whatsapp-bridge and Baileys 7.3.0. No sending,
no AI, no external services besides WhatsApp.

> Baileys is an unofficial client. WhatsApp may restrict numbers that use it.
> Use a dedicated number.

```bash
npm ci && npm run build
npm run pair                                   # scan the QR
npm run add -- channel https://whatsapp.com/channel/XXXX
npm run add -- group "name"                    # then send the shown code in the group
npm run add -- dm 2010XXXXXXXX "name"
npm start        # background
npm run status
npm run logs
npm run export   # messages.json + messages.jsonl
npm stop
npm run install-agent     # optional: start at login
```

`add channel|group` needs the collector stopped (one connection only).

Data is in `~/.apex-whatsapp-collector/` (auth, data/collector.db, media,
exports, logs, config.json), outside Git. `config.json` also accepts
`maxMediaMB` (default 16) and `channelPollMinutes` (default 5).

**What is sent to WhatsApp:** only protocol traffic (login, keys, delivery and
retry receipts, channel live-updates subscription and history fetch). No
messages, reactions, read receipts, joins or settings changes. Senders may see
"delivered" ticks for messages the linked account receives.

**Limits:** video and audio are recorded as metadata only. Channel support in
Baileys is less mature than groups; posts are both pushed live and fetched
every few minutes (the stored `via` column says which path delivered a post). The
fetch uses its own query because `newsletterFetchMessages` was never answered. Channel
deletions are not tracked.
