# Cloud migration (branch `cloud`), state on 26 December 2026

**Nothing is deployed yet.** No cloud account exists for this project.

## Checked against official pages
| Fact | Source |
|---|---|
| ChatGPT plan usage in other apps does not support image generation | developers.openai.com/siwc/token-sharing-open-source/preview-limitations |
| That route is documented for open-source and locally hosted apps; remotely hosted or paid apps use an interest form | developers.openai.com/siwc/token-sharing-open-source |
| Oracle Always Free: Ampere A1 2 OCPU / 12 GB, 200 GB disk; idle instances (under 20% CPU, network and memory for 7 days) may be reclaimed | docs.oracle.com, Always Free Resources |
| Workers AI: 10,000 neurons a day, reset 00:00 UTC; on the free plan further requests fail | developers.cloudflare.com/workers-ai/platform/pricing |
| Gemini free tier: content is used to improve Google products; users must be 18+ | Gemini API pricing and terms |
| Google Cloud free e2-micro needs a billing account (US regions, 1 GB egress) | docs.cloud.google.com/free |
| Azure for Students: no card, $100 for 12 months, full-time university students | azure.microsoft.com/free/students |

Not verified: whether Oracle sign-up needs a payment card (its FAQ refused automated reading). Oracle normally asks for one for identity.

## Built on this branch
- Creative Studio page: posters with the real logo and verified title/deadline, manual image replacement, download.
- Writer in the APEX voice through Workers AI, with a check that flags numbers and links absent from the source.
- Persistent AI queue: pauses on an exhausted allowance, retries with backoff, gives up after five failures.
- Zero-cost mode: paid AI providers are refused.
- Server pieces: `deploy/export-for-cloud.sh`, `deploy/install.sh`, `deploy/apex.service`, private HTTPS through Tailscale (no domain).

## Tested
| What | How |
|---|---|
| Poster rendering | real, on this Mac (fonts on Linux not yet checked) |
| Data export without sessions or keys | real, on a copy of the data |
| Workers AI text and image, quota pause and resume | **simulated** local stand-in |
| `install.sh`, systemd unit, Tailscale access, reboot recovery | **not run** (no server) |

## Cost
$0 with Oracle Always Free, Workers AI free plan and Tailscale's personal plan (the Tailscale plan was not re-checked). Do not upgrade any of the accounts.

## Your steps
1. Create an Oracle Cloud account (you enter any card yourself) and an Ubuntu 24.04 A1 instance, 1–2 OCPU / 6–12 GB.
2. Create a Cloudflare account, copy the Account ID, create a Workers AI token; enter both in Creative Studio.
3. Create a Tailscale account; install it on your phone and the server.
4. On the Mac run `deploy/export-for-cloud.sh`, copy the file and this repository to the server, run `deploy/install.sh <file>`.
5. Scan the two QR codes from the cloud dashboard. Then stop the Mac copy (`npm run autostart disable`) so only one instance publishes.

## Not done
Verification against official opportunity websites; three named automation modes; publishing calendar; the other new dashboard sections; APEX Discover hand-off; dead-letter view for publishing; cloud backup off the server; private GitHub repository (nothing pushed).

The unofficial WhatsApp library (Baileys) is not authorised by WhatsApp; a data-centre address may raise the risk of the number being restricted.

## Providers checked on 27 December 2026 (official pages)
| Provider | No card? | Free resources | Use for APEX |
|---|---|---|---|
| Altare (altare.gg) | not stated | 1 app, 4 GB RAM, 15 GB disk; 13+ (under 18 with a parent's permission), one account | best candidate for the single main server; bot and persistence fit still to be confirmed |
| Railway | yes | $5 usage a month, 0.5 GB RAM, 0.5 GB volume; acceptable use bans bots that break a service's terms | second candidate |
| Waifly | yes | 300 MB RAM, no shell, tunnels banned | too small |
| Northflank | **no**, payment method required | | excluded |
| Cloudflare Workers / Durable Objects | not stated | 100k requests a day, 10 ms CPU, 5 cron triggers | AI only; cannot hold a WhatsApp connection within these limits |

OpenAI API credits come with ChatGPT **Pro and Business only** (developers.openai.com/api/docs/guides/chatgpt-api-credits); Plus does not qualify. The Images provider was not built.

**Distributed orchestrator: not built.** With one free host able to run the whole platform, splitting it across providers would add duplicate-send risk and no capacity. The single database already owns every job.
