# Test report — 2026-12-25

macOS (Darwin 27.3), Node 22.23.4, Google Chrome.

## Automated
- `npm test`: 20 passed, 0 failed. `npm run lint` and type check: clean.
- `npm run e2e`: passed: first-run login; QR then connected; group source added; duplicate merged, edit and approval; publishing held by emergency stop then sent once; rule dry run; 13 sections in English LTR and Arabic RTL with no horizontal overflow; same at 390px; no console errors.
- Manual CLI run: start, status, backup, restore, restart, stop; listening on 127.0.0.1 only.

## Real, simulated, untested
| Area | Status |
|---|---|
| Import of 5 real channel posts and their images (collected by the original collector), extraction, storage | **real data** |
| Accounts, QR, reconnect, number replacement, collection, dedupe, publishing queue, opt-out, crash recovery | **simulated** provider |
| Network interruption | **simulated** disconnect only |
| Linking a real account in this platform and collecting live | **not tested** |
| Sending any real message (group, channel, contact) | **not tested**; nothing was sent |
| AI extraction against a real provider | **not tested** |
| Screenshots in `docs/screenshots` | synthetic data, simulated provider |

## Resources (measured)
- Real instance, idle, no account linked: 10 MB resident, 0.1% CPU. Simulated instance just after start: 34 MB. Expect more with accounts connected.
- Data folder after importing 5 posts: 2.4 MB. Build output 444 KB, `node_modules` 160 MB.

## Original project integrity
Snapshot before the work, compared after: Git HEAD, branch, remotes and status identical; SHA-256 of all 71 files identical; `node_modules` and `dist` identical; `.git/config`, `HEAD` and collector `config.json` identical. The original collector (pid 11422) kept running throughout.
