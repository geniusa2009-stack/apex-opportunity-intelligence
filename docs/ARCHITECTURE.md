# Architecture

One Node process, one SQLite file, no frontend framework.

```
WhatsApp ──> provider.ts ──> accounts.ts ──> ingest.ts ──> opportunities.ts (extract.ts, ai.ts)
                 ▲                                             │
                 └──── publisher.ts <── rules.ts <─────────────┘
server.ts (login, CSRF, SSE) ── api.ts ── public/ (dashboard)
```

| File | Role |
|---|---|
| `provider.ts` | the only WhatsApp adapter (Baileys); encrypted auth state; the only place that sends |
| `fake.ts` | simulated provider with the same interface |
| `accounts.ts` | accounts, QR, reconnect, safe number replacement, isolation |
| `ingest.ts` | allowlist, filters, message storage, media, opt-out replies |
| `extract.ts`, `ai.ts` | rule extraction; optional AI checked against the original text |
| `opportunities.ts` | dedupe, review states, edits, merge, history |
| `publisher.ts` | queue, approval and allowlist checks, rate limits, emergency stop |
| `rules.ts` | conditions, actions, dry run |

## Reused from the collector
Connection and backoff logic, message normalization, channel post query, media download, logger with redaction, atomic writes, process lock.

## Choices
- **Baileys, not whatsmeow.** The collector already works on it. whatsmeow is Go and would mean a second runtime; only its channel-history query format is borrowed, because Baileys' own call is never answered.
- **No official Cloud API adapter.** It cannot read groups or channels. It could be added behind the `Provider` interface for business messaging.
- **A send is never silently repeated.** The WhatsApp message id is chosen before sending. If the outcome is unknown (timeout, crash), the job is marked `unknown` and a person decides.

## Security
127.0.0.1 only; Host and Origin checked; scrypt password; HttpOnly SameSite=Strict cookie; CSRF header; login rate limit; strict CSP; all page text set as text, never HTML; sessions and AI key sealed with AES-256-GCM, key in the macOS Keychain; data files owner-only; media served only from the media folder, non-images as downloads.

The database itself (messages, contacts, opportunities) is **not** encrypted; it relies on file permissions and disk encryption (FileVault).
