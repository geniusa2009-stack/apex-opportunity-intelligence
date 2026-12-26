# Acceptance report — 2026-12-26

Times below are UTC. **REAL** means it ran against WhatsApp or the live instance. **SIMULATED** means the in-process fake provider or a stub model: it proves this platform's logic, not WhatsApp's or a model's behaviour.

## REAL VERIFIED
| What | Evidence |
|---|---|
| QR pairing of an account in this platform | account 1 linked by the owner's scan, 25 Dec; state `connected` |
| Session survives restart, no new QR | restart 23:24:28 → connected 23:24:35; again at 23:33 |
| Recovery after a crash (`kill -9`, then `npm start`) | 23:25:39 connecting → 23:25:47 connected; `PRAGMA quick_check` = ok |
| Group discovery | audit `account.visible`: 147 groups |
| Adding a channel source by link from the dashboard | audit `source.added channel Apex` |
| Channel history (recent posts) | the 5 posts were fetched again on each start and recognised as known (`duplicate_messages` = 50), none marked edited after the fix |
| Arabic text, links, images of 5 posts; rule extraction | imported from the original collector's export, read-only; 5 opportunities |
| Listens on localhost only; data owner-only | `lsof`: 127.0.0.1:4817; directories 0700, files 0600 |
| Log holds no session keys or chat numbers | pattern search of `server.log`: 0 matches |

### Added later on 26 Dec
| What | Evidence |
|---|---|
| Automatic start enabled with the owner's approval; restarts after `kill -9` | LaunchAgent loaded; pid 21908 killed, pid 22229 started by launchd, both accounts reconnected. A reboot with it enabled has not happened yet |
| Second real account | account 10 (publish role) connected alongside account 1 |
| A real publishing destination added from the dashboard | one group, on account 10 |
| One real message with an image to the owner's test group, after explicit approval | job 1 `sent` at 14:51:09, 1 attempt; opportunity 3 → published. Queued through the publisher module from a one-off script (not the dashboard form), delivered by the running server. "Sent" means WhatsApp accepted it, not that it was read |

## SIMULATED only
| What | How |
|---|---|
| Second account, switching primary, isolation between accounts | integration and browser tests |
| Replacing a number keeps opportunities, sources, destinations (and cancel keeps the old one) | integration and browser tests |
| Real-time group and private-chat collection, filters, edits | fake messages |
| Network drop and automatic reconnect | fake disconnect |
| Semantic de-duplication with a model | stub OpenAI-compatible endpoint; no model judged anything |
| AI extraction and its checks against the original text | unit test on fixed output |
| Publishing: destinations, consent, opt-out, schedule, pause, cancel, retry, duplicate block, rate limits, emergency stop | fake provider; nothing left this machine |
| Every dashboard control | `test/e2e-controls.ts`: 54 effects checked in Chrome |

Not pressed in the browser: job **Retry**, and **Merge / Not a duplicate** on a suggestion (their server actions are covered by integration tests).

## BLOCKED — needs the owner
| What | Exact action |
|---|---|
| Live collection (text, image, document) | add a test group as a source, then post in it from another phone |
| Private-chat collection | add an authorized number as a source and have it send a post |
| Real network interruption | turn Wi-Fi off for 30 s and on again, account connected |
| Older group messages on request | after one live message, press **Request older messages** |
| AI extraction and model de-duplication | enter an API key in Settings (paid), or install a local model in Ollama (a download); then press **Test AI** |

## NOT IMPLEMENTED
- Embedding-based similarity; without a model, differently worded posts are only *suggested* when category and deadline also match.
- OCR of images. Video and audio files are recorded, not downloaded.
- Official WhatsApp Cloud API adapter. Bulk history download.
- Listing followed channels (not offered to linked devices).
- Several dashboard users.

Contacts page: the real account has shown **0 contacts**, because history sync is off and WhatsApp has sent no contact events. Add private sources by number.

## Bugs found by real use, now fixed
1. Fetching the channel marked all 5 imported posts "edited" and pushed them to *needs verification*. Fixed; the 5 were restored after confirming their text was byte-identical to the export (audit `repair.false_edit`, database backed up first).
2. One held Enter / repeated clicks created 8 empty accounts in 5 seconds. Now one pairing at a time.
3. Unpaired accounts asked for new QR codes forever. Now they stop when the code expires. The 8 empty accounts are still listed, disconnected; they are yours to remove.
4. A skipped live refresh cancelled a refresh already running, leaving a stale screen after publishing.
5. A live refresh could wipe a half-filled form.

## Security findings
| Finding | Status |
|---|---|
| Choosing Anthropic without a saved key would use credentials found in the environment | fixed: a saved key is required |
| `ws` (runtime, via Baileys): memory exhaustion, high | fixed: 8.23.4; runtime audit 0 vulnerabilities |
| Lint tooling: 7 moderate advisories (development only) | open |
| Live event streams stayed open after sign-out | fixed |
| Database (messages, opportunities) not encrypted at rest | open; rely on FileVault |
| Sign-in rate limit is global, so a local process can lock you out for 5 minutes | open |

## Resources (measured, one account connected, idle)
- Memory footprint 67 MB (peak 142 MB). The earlier "10 MB" figure was resident size on a swapping machine and understated it.
- CPU 0.77 s over 120 s (about 0.6 %).
- Data folder 3.4 MB; build 512 KB; `node_modules` 160 MB.
- The Mac itself was under heavy load while testing: load average about 70, swap 9.6 of 10 GB, disk 97 % full (17 GB free). Media downloads now pause below 1 GB free.

## Automated results
`npm test` 24/24. Lint and type check clean. Browser tests: main flow passed; 54 control effects passed.

## Original project
Compared with the snapshot taken before the first work: Git HEAD, branches, remotes, status; SHA-256 of all 71 files; `node_modules` and `dist`; `.git/config`, `HEAD`, collector `config.json` — all identical. Its collector (pid 11422) stayed running. Its WhatsApp session was never opened by this platform.
