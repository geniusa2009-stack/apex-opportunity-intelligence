# Web Sources (branch `web-intelligence`)

Add a site under **Web Sources**; the platform reads new and changed pages on a schedule and feeds them into the same opportunity pipeline as WhatsApp. Nothing is published without review.

Methods: RSS/Atom, sitemap, listing page, single page, plus JSON-LD on any page. "Automatic" tries the advertised feed, then the page's links, then the sitemap.

Safety: public addresses on ports 80/443 only (checked on every DNS answer and redirect), robots.txt obeyed, 2.5 s between requests to one site, 2 MB and 20 s limits, page text is treated as data.

## Real run, 27 December 2026 (temporary instance, simulated WhatsApp, real websites)
| Site | Method chosen | Result |
|---|---|---|
| opportunitydesk.org | feed | 10 opportunities over two cycles |
| youthop.com | listing | 2 opportunities; category pages skipped; one fetch timed out on a loaded machine |
| scholars4dev.com | listing | 2 opportunities; list and referral pages skipped |

Re-reading the same pages added nothing (14 before, 14 after; youthop's recheck timed out).

## Limits
- Deadlines and facts come from the page read, usually an aggregator. **They are not verified on the official site.**
- No PDF, no JavaScript-rendered pages, no site-specific JSON APIs.
- The three sites' terms of use were not reviewed; only robots.txt was applied. Read them before leaving a source on.
