# Cloud deployment (branch `cloud-deploy`), 27 December 2026

**Nothing is deployed.** No account exists yet for any provider below.

## Who does what
| Provider | Role | State |
|---|---|---|
| Altare, Always Free (4 GiB, 125% CPU, 15 GiB, 1 Docker app) | the whole platform: dashboard, database, WhatsApp, websites, APEX ONE, jobs | image written, **not yet built to completion**; account needed |
| Cloudflare Workers AI (free) | Arabic post text and FLUX image backgrounds | code ready, tested only against a stand-in |
| GitHub (private repo `apex-opportunity-intelligence`, Actions, Container Registry) | source, image build and smoke test, holds the image | repo pushed; **Actions blocked by an account billing lock** |
| Railway Free (0.5 GB RAM, 0.5 GB volume, sleeps without outbound traffic) | fallback only; likely too small for Chromium | not tested |
| Northflank | excluded: needs a payment method | |
| Waifly, Render free, Hugging Face free | excluded: too small, no persistent disk, or Docker is paid | |
| Koyeb | not used: free limits and card rule not stated | |

One host, one database: there is no second worker that could send a message twice. A multi-provider orchestrator is **not built**.

## Not stated by Altare, to check after sign-up
Whether the free plan asks for a card; whether Docker apps sleep when idle; where the data folder is mounted; whether a non-root container can write to it. If it asks for a card, stop.

## Image build
`.github/workflows/cloud.yml` tests, builds the linux/amd64 image (APEX ONE cloned from its own repository at 137c3d5), runs `tools/cloud_smoke.mjs` against it (setup code, APEX ONE guide, restart, data kept), checks the real WhatsApp client starts, then pushes the image privately. It has **never run**: GitHub refused the job ("recent account payments have failed or your spending limit needs to be increased"). Do not raise the limit or pay. Public repositories on the same account still run, so the choices are:
1. Make the repository public (the source becomes visible to anyone, including the commit author e-mail); free, needs the owner's approval. Not tried, so not guaranteed to clear the block; the image would still be pushed privately.
2. Build on the Mac (emulated amd64, about 14 GB free disk; an earlier build was cut off by a restart).

The container has therefore never run.

## Your steps, once an image exists
1. Altare account (13+, under 18 needs a parent's permission; one account only). If it asks for a card, stop.
2. Docker App from `ghcr.io/geniusa2009-stack/apex-intelligence:latest`, port 4817, with:
   - `APEX_PUBLIC_HOST` = the HTTPS host name Altare gives the app
   - `APEX_SETUP_CODE` = a long random text only you know (`openssl rand -hex 16`)
   - `APEX_HOME` = the data folder path, and `APEX_KEY_FILE` = that path + `/vault.key`
3. A private image needs registry credentials in Altare (a GitHub token with `read:packages` only, typed by you). Whether Altare supports this is not stated.
4. Open the dashboard, enter the setup code once, choose the administrator password.
5. Add the websites, connect Cloudflare in Creative Studio (text and FLUX images), pair WhatsApp by QR (new linked devices; no session is copied).
6. Stop the Mac copy (`npm run autostart disable`) before the cloud one is allowed to publish.

To carry the collected data over instead of starting empty, see `deploy/export-for-cloud.sh`.

## APEX ONE guides
- Uses APEX ONE's own composer, chrome, fonts and editorial QA (page overflow, hidden text, fonts, palette, text order, PDF renderer comparison) through `tools/apex_one_bridge.py`, on a copy. The original is not modified.
- APEX ONE renders these in **reference mode** and marks them not releasable: it refuses production output until its brand package and typography are approved (its `BRAND_PACKAGE_INTAKE.md`). Treat the PDFs as drafts.
- Contrast and raster checks are not implemented by APEX ONE. Export is PDF only.

## Verification and reports
- A website opportunity cannot be published until a person marks it verified; a changed page removes the mark.
- "Check official source" shows whether the page answers and whether the deadline and title appear on it. It never verifies by itself. Only 404/410 count as a broken link.
- Weekly report: verified, approved opportunities closing within 45 days, as an APEX ONE PDF.
- Publishing calendar: queued posts and deadlines in the next 30 days.

## Not done
Deployment; the Mac-off test; multi-provider orchestrator and failover; quota dashboard; a real Cloudflare AI run; OpenAI images (no API route through a ChatGPT subscription; promotional credits only on eligible plans); APEX ONE's newer composition engine (953065e, not pushed to its repository); APEX Discover hand-off; learning from edits; PDF and JavaScript pages as sources.
