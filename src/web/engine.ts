/**
 * Website sources: discover pages, read new or changed ones, and hand them to
 * the same opportunity pipeline as WhatsApp posts. Nothing here publishes.
 */
import { linkKind } from "../verify.js";
import { createHash } from "node:crypto";

import { now, type Db, type Row } from "../db.js";
import { extract } from "../extract.js";
import type { Logger } from "../logger.js";
import type { Fetcher } from "./fetch.js";
import { listingLinks, parseFeed, parsePage, parseSitemap, type Link, type Page } from "./parse.js";

export const METHODS = ["auto", "feed", "sitemap", "listing", "page"] as const;
type Method = (typeof METHODS)[number];

export interface WebDeps {
  db: Db;
  fetcher: Fetcher;
  logger: Logger;
  /** process stored messages into opportunities */
  kick: () => Promise<void>;
  changed: (topic: string) => void;
}

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const words = (v: unknown) => String(v ?? "").split(/[,،\n]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
const today = () => now().slice(0, 10);

/** The message body the pipeline reads; only facts found on the page. */
function compose(page: Page, url: string): string {
  return [
    page.title,
    page.organization && `Organization: ${page.organization}`,
    page.deadline && `Deadline: ${page.deadline}`,
    page.officialLink && `Official link: ${page.officialLink}`,
    page.text,
    `Source page: ${url}`,
  ].filter(Boolean).join("\n").slice(0, 7000);
}

export class Web {
  private readonly running = new Set<number>();

  constructor(private readonly deps: WebDeps) {}

  private get db(): Db {
    return this.deps.db;
  }

  source(id: number): Row {
    const row = this.db.get("SELECT * FROM web_sources WHERE id=?", id);
    if (!row) throw new Error("website not found");
    return row;
  }

  log(sourceId: number, level: "info" | "warn", message: string): void {
    this.db.run("INSERT INTO web_logs (source_id, ts, level, message) VALUES (?,?,?,?)", sourceId, now(), level, message.slice(0, 500));
    this.db.run("DELETE FROM web_logs WHERE source_id=? AND id NOT IN (SELECT id FROM web_logs WHERE source_id=? ORDER BY id DESC LIMIT 200)", sourceId, sourceId);
  }

  private async body(url: string): Promise<string> {
    const res = await this.deps.fetcher.get(url);
    if (res.status !== 200) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return res.body;
  }

  /** Candidate opportunity pages, newest first where the site says so. */
  async discover(url: string, method: Method): Promise<{ method: Exclude<Method, "auto">; links: Link[] }> {
    if (method === "page") return { method, links: [{ url, title: "" }] };
    if (method === "feed") return { method, links: parseFeed(await this.body(url), url) };
    if (method === "listing") return { method, links: listingLinks(await this.body(url), url) };
    if (method === "sitemap") {
      let target = url;
      if (!/sitemap|\.xml($|\?)/i.test(url)) target = (await this.deps.fetcher.sitemaps(url))[0] ?? new URL("/sitemap.xml", url).href;
      const first = parseSitemap(await this.body(target), target);
      const child = first.maps.find((m) => /post|opportunit|scholar|news/i.test(m)) ?? first.maps[0];
      const links = first.pages.length || !child ? first.pages : parseSitemap(await this.body(child), child).pages;
      return { method, links: links.filter((l) => new URL(l.url).pathname.length > 1) };
    }
    // auto: a feed the page advertises, then the page itself as a listing, then the sitemap
    const res = await this.deps.fetcher.get(url);
    if (res.status !== 200) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    if (/xml|rss|atom/i.test(res.type) && /<(rss|feed|rdf:RDF)[\s>]/.test(res.body)) return { method: "feed", links: parseFeed(res.body, url) };
    const advertised = /<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/i.exec(res.body)?.[0];
    const href = advertised && /href=["']([^"']+)["']/i.exec(advertised)?.[1];
    if (href) {
      try {
        const feed = new URL(href.replace(/&amp;/g, "&"), url).href;
        const links = parseFeed(await this.body(feed), feed);
        if (links.length) return { method: "feed", links };
      } catch (error) {
        this.deps.logger.warn("web_feed_unusable", { error });
      }
    }
    const listed = listingLinks(res.body, url);
    if (listed.length >= 3) return { method: "listing", links: listed };
    try {
      const map = await this.discover(url, "sitemap");
      if (map.links.length) return map;
    } catch (error) {
      this.deps.logger.warn("web_sitemap_unusable", { error });
    }
    return { method: listed.length ? "listing" : "page", links: listed.length ? listed : [{ url, title: "" }] };
  }

  private async read(url: string): Promise<Page> {
    const res = await this.deps.fetcher.get(url);
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    if (!/html/i.test(res.type)) throw new Error("not an HTML page (PDF and other files are not read)");
    return parsePage(res.body, res.url);
  }

  /** Whether the application address answers. It says nothing about the facts on it. */
  async checkLink(url: string): Promise<string> {
    try {
      const res = await this.deps.fetcher.get(url);
      return res.status === 200 ? "ok" : `answered HTTP ${res.status}${linkKind(res.status) === "broken" ? "" : " (not proof that the link is wrong)"}`;
    } catch (error) {
      return `not checked (${(error as Error).message.slice(0, 80)})`;
    }
  }

  /** Why a page should not become an opportunity, or null. */
  private reject(source: Row, page: Page, text: string): string | null {
    const lower = text.toLowerCase();
    const must = words(source.keywords);
    if (must.length && !must.some((w) => lower.includes(w))) return "no required keyword";
    if (words(source.excluded).some((w) => lower.includes(w))) return "excluded keyword";
    // round-ups and referral pages mention scholarships without being one call
    if (/^\s*(top\s+\d+|\d+\s+(best|top|fully)|list of|referrals?\b|how to )|\bscholarships (in|for) .*(students)?$|أفضل \d+|قائمة /i.test(page.title)) return "a list or guide, not one opportunity";
    const data = extract(text);
    // an article is not an opportunity unless it offers something to apply for
    if (!data.isOpportunity || !(data.deadlineText || /apply|application|register|التقديم|التسجيل|قدّ?م|سجل/i.test(page.text))) return "does not read as an opportunity";
    const deadline = page.deadline ?? data.deadline;
    if (deadline && deadline < today()) return `expired (${deadline})`;
    const countries = words(source.countries);
    if (countries.length && data.countries.length && !data.countries.some((c) => countries.includes(c.toLowerCase()))) return "other countries";
    const languages = words(source.languages);
    if (languages.length && !languages.includes(data.language) && data.language !== "mixed") return "other language";
    const categories = words(source.categories);
    if (categories.length && !categories.includes(data.category)) return "other category";
    return null;
  }

  async preview(id: number): Promise<{ method: string; found: number; items: Array<{ url: string; title: string; deadline: string | null; officialLink: string | null; verdict: string }> }> {
    const source = this.source(id);
    const { method, links } = await this.discover(source.listing_url || source.url, source.method as Method);
    const items = [];
    for (const link of links.slice(0, 4)) {
      try {
        const page = await this.read(link.url);
        const text = compose(page, link.url);
        items.push({ url: link.url, title: page.title || link.title, deadline: page.deadline ?? extract(text).deadline, officialLink: page.officialLink, verdict: this.reject(source, page, text) ?? "opportunity" });
      } catch (error) {
        items.push({ url: link.url, title: link.title, deadline: null, officialLink: null, verdict: (error as Error).message });
      }
    }
    return { method, found: links.length, items };
  }

  private store(source: Row, url: string, text: string, existing: Row | undefined): number {
    const jid = `web:${source.id}`;
    if (existing?.message_ref) {
      this.db.run("UPDATE messages SET text=?, content_hash=?, edited_at=? WHERE id=?", text, sha(text), now(), existing.message_ref);
      // a changed page needs a person to look before anything else goes out
      for (const o of this.db.all("SELECT id, state FROM opportunities WHERE message_ref=?", existing.message_ref)) {
        this.db.run("UPDATE opportunities SET state=CASE WHEN state IN ('rejected','archived') THEN state ELSE 'needs_verification' END, verification='unverified', updated_at=? WHERE id=?", now(), o.id);
        this.db.run("UPDATE jobs SET status='paused', error='source page changed' WHERE opportunity_id=? AND status='queued'", o.id);
        this.db.run("INSERT INTO history (opportunity_id, ts, actor, action, detail) VALUES (?,?,'system','source_changed',?)", o.id, now(), url);
      }
      return existing.message_ref as number;
    }
    return this.db.run(
      `INSERT INTO messages (source_jid, message_id, source_id, account_id, source_name, source_type, ts, collected_at, via, text, content_hash)
       VALUES (?,?,NULL,NULL,?,'web',?,?,'web',?,?)`,
      jid, sha(url).slice(0, 32), source.name, Math.floor(Date.now() / 1000), now(), text, sha(text),
    ).id;
  }

  async collect(id: number): Promise<{ found: number; added: number; updated: number; skipped: number; failed: number }> {
    if (this.running.has(id)) throw new Error("already collecting");
    this.running.add(id);
    const result = { found: 0, added: 0, updated: 0, skipped: 0, failed: 0 };
    const source = this.source(id);
    try {
      const { method, links } = await this.discover(source.listing_url || source.url, source.method as Method);
      result.found = links.length;
      let budget = Number(source.max_pages);
      for (const link of links) {
        if (!budget) break;
        const known = this.db.get("SELECT * FROM web_items WHERE source_id=? AND url=?", id, link.url);
        // known pages are re-checked daily for changed deadlines or conditions
        // a sitemap date newer than our last look means "read it now"; an older one means nothing to do
        const moved = link.updated ? Date.parse(link.updated) > Date.parse(known?.checked_at) : null;
        if (known && (!source.monitor_updates || moved === false || (moved === null && Date.now() - Date.parse(known.checked_at) < 86_400_000))) continue;
        if (!known && !source.discover_new) continue;
        budget--;
        try {
          const page = await this.read(link.url);
          const text = compose(page, link.url);
          // the hash ignores counters and dates a site changes on every view
          const hash = sha([page.title, page.deadline, page.officialLink, page.text.replace(/\d+\s*(views|comments|shares|مشاهدة)/gi, "")].join("|"));
          if (known?.hash === hash) {
            this.db.run("UPDATE web_items SET checked_at=? WHERE id=?", now(), known.id);
            continue;
          }
          const why = known?.message_ref ? null : this.reject(source, page, text);
          const linkStatus = why || !page.officialLink ? null : await this.checkLink(page.officialLink);
          if (linkStatus && linkStatus !== "ok") this.log(id, "warn", `application link ${linkStatus}: ${page.officialLink}`);
          const ref = why ? null : this.store(source, link.url, text, known);
          this.db.run(
            `INSERT INTO web_items (source_id, url, title, hash, status, message_ref, deadline, first_seen, checked_at, link_status) VALUES (?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(source_id, url) DO UPDATE SET link_status=excluded.link_status, title=excluded.title, hash=excluded.hash, status=excluded.status, message_ref=excluded.message_ref, deadline=excluded.deadline, checked_at=excluded.checked_at`,
            id, link.url, page.title || link.title, hash, why ?? "collected", ref, page.deadline ?? extract(text).deadline, now(), now(), linkStatus,
          );
          if (why) result.skipped++;
          else if (known?.message_ref) result.updated++;
          else result.added++;
          if (why) this.log(id, "info", `skipped, ${why}: ${link.url}`);
        } catch (error) {
          result.failed++;
          this.log(id, "warn", `${(error as Error).message}: ${link.url}`);
        }
      }
      this.db.run("UPDATE web_sources SET last_run=?, last_method=?, last_error=NULL, failures=0, next_run=? WHERE id=?",
        now(), method, new Date(Date.now() + Number(source.frequency_minutes) * 60_000).toISOString(), id);
      this.log(id, "info", `${method}: ${result.found} links, ${result.added} new, ${result.updated} changed, ${result.skipped} skipped, ${result.failed} failed`);
    } catch (error) {
      const failures = Number(source.failures) + 1;
      const wait = Math.min(Number(source.frequency_minutes) * 2 ** failures, 1440);
      this.db.run("UPDATE web_sources SET last_run=?, last_error=?, failures=?, next_run=? WHERE id=?",
        now(), (error as Error).message.slice(0, 200), failures, new Date(Date.now() + wait * 60_000).toISOString(), id);
      this.log(id, "warn", (error as Error).message);
      throw error;
    } finally {
      this.running.delete(id);
      if (result.added) await this.deps.kick();
      this.deps.changed("web");
    }
    return result;
  }

  /** One due source at a time keeps memory and bandwidth small. */
  async tick(): Promise<void> {
    if (this.running.size) return;
    const due = this.db.get("SELECT id FROM web_sources WHERE enabled=1 AND (next_run IS NULL OR next_run<=?) ORDER BY next_run LIMIT 1", now());
    if (due) await this.collect(due.id as number).catch((error: unknown) => this.deps.logger.warn("web_collect_failed", { error }));
  }

  /** Creates or edits a source from dashboard input. */
  save(input: Record<string, unknown>, id?: number): number {
    const old = id ? this.source(id) : undefined;
    const pick = (key: string, column: string, max = 300) => String(input[key] ?? old?.[column] ?? "").trim().slice(0, max);
    const number = (key: string, column: string, fallback: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(input[key] ?? old?.[column] ?? fallback)) || fallback));
    const flag = (key: string, column: string) => (key in input ? (input[key] ? 1 : 0) : Number(old?.[column] ?? 1));
    const url = pick("url", "url", 500);
    const listing = pick("listingUrl", "listing_url", 500);
    for (const value of [url, listing].filter(Boolean)) if (!/^https?:\/\/[^\s]+\.[^\s]+/i.test(value)) throw new Error("enter a full address starting with https://");
    if (!url) throw new Error("enter the website address");
    const method = pick("method", "method") || "auto";
    if (!(METHODS as readonly string[]).includes(method)) throw new Error("unknown method");
    const values = [
      pick("name", "name", 80) || new URL(url).hostname, url, listing, method,
      number("frequency", "frequency_minutes", 360, 60, 10080), number("maxPages", "max_pages", 10, 1, 30),
      pick("categories", "categories"), pick("countries", "countries"), pick("languages", "languages"), pick("keywords", "keywords"), pick("excluded", "excluded"),
      flag("discoverNew", "discover_new"), flag("monitorUpdates", "monitor_updates"), flag("enabled", "enabled"),
    ];
    const columns = "name, url, listing_url, method, frequency_minutes, max_pages, categories, countries, languages, keywords, excluded, discover_new, monitor_updates, enabled";
    if (old) {
      this.db.run(`UPDATE web_sources SET ${columns.split(", ").map((c) => c + "=?").join(", ")}, next_run=NULL WHERE id=?`, ...values, id!);
      return id!;
    }
    return this.db.run(`INSERT INTO web_sources (${columns}, created_at) VALUES (${values.map(() => "?").join(",")},?)`, ...values, now()).id;
  }

  list(): Row[] {
    return this.db.all(`SELECT s.*, (SELECT COUNT(*) FROM web_items i WHERE i.source_id=s.id AND i.status='collected') AS collected FROM web_sources s ORDER BY s.id`);
  }

  detail(id: number): Row {
    return {
      logs: this.db.all("SELECT ts, level, message FROM web_logs WHERE source_id=? ORDER BY id DESC LIMIT 60", id),
      items: this.db.all("SELECT url, title, status, deadline, link_status AS linkStatus, checked_at AS checkedAt FROM web_items WHERE source_id=? ORDER BY id DESC LIMIT 60", id),
    };
  }

  /** Collected opportunities stay. */
  remove(id: number): void {
    this.source(id);
    for (const table of ["web_items", "web_logs"]) this.db.run(`DELETE FROM ${table} WHERE source_id=?`, id);
    this.db.run("DELETE FROM web_sources WHERE id=?", id);
  }
}
