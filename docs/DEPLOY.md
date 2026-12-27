# Cloud deployment (branch `apex-one`), 27 December 2026

**Nothing is deployed.** No account exists yet for any provider below.

## Who does what
| Provider | Role | State |
|---|---|---|
| Altare, Always Free (4 GiB, 125% CPU, 15 GiB, 1 Docker app) | the whole platform: dashboard, database, WhatsApp, websites, APEX ONE, jobs | image written, **not yet built to completion**; account needed |
| Cloudflare Workers AI (free) | Arabic post text and FLUX image backgrounds | code ready, tested only against a stand-in |
| GitHub Container Registry (private) | holds the image | account step |
| Railway Free (0.5 GB RAM, 0.5 GB volume, sleeps without outbound traffic) | fallback only; likely too small for Chromium | not tested |
| Northflank | excluded: needs a payment method | |
| Waifly, Render free, Hugging Face free | excluded: too small, no persistent disk, or Docker is paid | |
| Koyeb | not used: free limits and card rule not stated | |

One host, one database: there is no second worker that could send a message twice. A multi-provider orchestrator is **not built**.

## Not stated by Altare, to check after sign-up
Whether the free plan asks for a card; whether Docker apps sleep when idle; where the data folder is mounted; whether a non-root container can write to it. If it asks for a card, stop.

## Image build
The build has not finished once. The first try failed on a missing library (`libatomic1`, now added). The second was cut off when the app closed and the Mac restarted, and it was not repeated on this Mac. The container has therefore never run, on arm64 or on the amd64 that Altare needs. The build step below is its first real test.

## Your steps
1. Create the Altare account (13+, under 18 needs a parent's permission; one account only).
2. Create a GitHub token that can write packages, then on the Mac, with Docker open:
   ```bash
   docker login ghcr.io -u YOUR_GITHUB_USER
   ```
   ```bash
   docker buildx build --platform linux/amd64 -f deploy/Dockerfile --build-context apexone=$HOME/.apex-opportunity-intelligence/apex-one -t ghcr.io/YOUR_GITHUB_USER/apex-intelligence:1 --push .
   ```
   Keep the package **private**: it contains APEX ONE.
3. In Altare create a Docker App from that image, port 4817, with:
   - `APEX_PUBLIC_HOST` = the HTTPS host name Altare gives the app
   - `APEX_SETUP_CODE` = a long random text only you know (`openssl rand -hex 16`)
   - `APEX_HOME` = the data folder path, and `APEX_KEY_FILE` = that path + `/vault.key`
4. Open the dashboard, enter the setup code once, choose the administrator password.
5. Add the websites, connect Cloudflare in Creative Studio, pair WhatsApp by QR (new linked devices; no session is copied).
6. Stop the Mac copy (`npm run autostart disable`) before the cloud one is allowed to publish.

To carry the collected data over instead of starting empty, see `deploy/export-for-cloud.sh`.

## APEX ONE guides
- Uses APEX ONE's own composer, chrome, fonts and editorial QA (page overflow, hidden text, fonts, palette, text order, PDF renderer comparison) through `tools/apex_one_bridge.py`, on a copy. The original is not modified.
- APEX ONE renders these in **reference mode** and marks them not releasable: it refuses production output until its brand package and typography are approved (its `BRAND_PACKAGE_INTAKE.md`). Treat the PDFs as drafts.
- Contrast and raster checks are not implemented by APEX ONE. Export is PDF only.

## Not done
Deployment; the Mac-off test; failover; OpenAI images (API credits need ChatGPT Pro or Business); document templates beyond one brief; weekly reports; publishing calendar; APEX Discover hand-off; verification against provider sites; learning from edits; PDF and JavaScript pages as sources.
