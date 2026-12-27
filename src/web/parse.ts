/** Feeds, sitemaps, listing pages and article pages -> plain facts. Page content is data only. */
import { XMLParser } from "fast-xml-parser";
import { parse, type HTMLElement } from "node-html-parser";

/** Aggregators wrap the real address in their own redirect (…/link?u=…). */
export function unwrap(url: string): string {
  for (const [key, value] of new URL(url).searchParams) {
    if (/^(u|url|to|target|redirect)$/i.test(key) && /^https?:\/\//i.test(value)) return value.replace(/&amp;/g, "&");
  }
  return url;
}

export interface Link {
  url: string;
  title: string;
  /** sitemap lastmod */
  updated?: string;
}

export interface Page {
  title: string;
  text: string;
  officialLink: string | null;
  deadline: string | null;
  organization: string | null;
}

const absolute = (href: string, base: string): string | null => {
  try {
    const u = new URL(href, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    for (const p of [...u.searchParams.keys()]) if (/^(utm_|fbclid)/.test(p)) u.searchParams.delete(p);
    return u.href;
  } catch {
    return null;
  }
};

const many = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const str = (v: unknown): string => (typeof v === "object" && v ? String((v as Record<string, unknown>)["#text"] ?? "") : String(v ?? "")).trim();
/* eslint-disable @typescript-eslint/no-explicit-any */
const xml = (body: string): any => new XMLParser({ ignoreAttributes: false, processEntities: true, htmlEntities: true }).parse(body);

export function parseFeed(body: string, base: string): Link[] {
  const doc = xml(body);
  const rss = many<any>(doc.rss?.channel?.item ?? doc["rdf:RDF"]?.item).map((i) => ({ url: str(i.link), title: str(i.title) }));
  const atom = many<any>(doc.feed?.entry).map((e) => ({
    url: str((many<any>(e.link).find((l) => !l["@_rel"] || l["@_rel"] === "alternate") ?? {})["@_href"]),
    title: str(e.title),
  }));
  return [...rss, ...atom].flatMap((l) => {
    const url = absolute(l.url, base);
    return l.url && url ? [{ url, title: l.title }] : [];
  });
}

/** Newest first. `maps` are child sitemaps of a sitemap index. */
export function parseSitemap(body: string, base: string): { pages: Link[]; maps: string[] } {
  const doc = xml(body);
  const sorted = (list: any[]) => list.sort((a, b) => str(b.lastmod).localeCompare(str(a.lastmod)))
    .flatMap((u) => { const url = absolute(str(u.loc), base); return url ? [{ url, title: "", updated: str(u.lastmod) || undefined }] : []; });
  return { pages: sorted(many<any>(doc.urlset?.url)), maps: sorted(many<any>(doc.sitemapindex?.sitemap)).map((m) => m.url) };
}

const NOISE = "script, style, noscript, template, svg, nav, header, footer, aside, form, iframe";
const TOPIC = /scholar|fellowship|intern|competition|challenge|exchange|conference|volunteer|grant|program|award|olympiad|hackathon|summer|school|opportunit|منح|مسابق|تدريب|زمال|تبادل|مؤتمر|تطوع|برنامج|فرص/i;
const SKIP = /\/(tag|category|author|page|about|contact|privacy|terms|login|signup|register|cart|search|feed|wp-)(\/|$|-)|\.(jpe?g|png|gif|webp|svg|css|js|zip|mp4|pdf|xml)$/i;

/** Links on a listing page that look like individual opportunities. */
export function listingLinks(html: string, base: string): Link[] {
  const root = parse(html);
  root.querySelectorAll("script, style, nav, header, footer").forEach((n) => n.remove());
  const host = new URL(base).hostname.replace(/^www\./, "");
  const seen = new Map<string, string>();
  for (const a of root.querySelectorAll("a[href]")) {
    const url = absolute(a.getAttribute("href")!, base);
    if (!url) continue;
    const u = new URL(url);
    const title = a.text.replace(/\s+/g, " ").trim();
    if (u.hostname.replace(/^www\./, "") !== host || u.pathname.length < 2 || url === absolute(base, base) || SKIP.test(u.pathname)) continue;
    if (title.length < 20 || !TOPIC.test(title + " " + u.pathname)) continue;
    if (title.length > (seen.get(url)?.length ?? 0)) seen.set(url, title.slice(0, 300));
  }
  return [...seen].map(([url, title]) => ({ url, title }));
}

const blockText = (node: HTMLElement): string =>
  node.structuredText.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");

function jsonLd(root: HTMLElement): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  const walk = (v: any) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      out.push(v);
      if (v["@graph"]) walk(v["@graph"]);
    }
  };
  for (const s of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      walk(JSON.parse(s.rawText));
    } catch {
      /* broken markup on the site; the page text is still used */
    }
  }
  return out;
}

export function parsePage(html: string, base: string): Page {
  const root = parse(html);
  const data = jsonLd(root);
  const typed = data.find((d) => /JobPosting|Event|Scholarship|Grant|EducationalOccupationalProgram|Course/.test(String(d["@type"])));
  const meta = (name: string) => root.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content")?.trim() ?? "";
  const rawDate = typed?.validThrough ?? typed?.applicationDeadline ?? typed?.expires;
  const org = typed?.hiringOrganization ?? typed?.organizer ?? typed?.provider ?? typed?.funder;
  root.querySelectorAll(NOISE).forEach((n) => n.remove());
  root.querySelectorAll("[class*=share], [class*=related], [class*=comment], [class*=sidebar], [class*=newsletter], [class*=advert]").forEach((n) => {
    // never drop a wrapper that holds most of the page
    if (n.text.length < root.text.length / 3) n.remove();
  });
  const candidates = root.querySelectorAll("article, main, [class*=entry-content], [class*=post-content], [itemprop=articleBody]");
  const main = candidates.sort((a, b) => b.text.length - a.text.length).find((n) => n.text.trim().length > 300) ?? root.querySelector("body") ?? root;
  const host = new URL(base).hostname.replace(/^www\./, "");
  // the page's own structured data naming the provider's page wins over guessing from link labels
  const named = typeof typed?.sameAs === "string" ? absolute(typed.sameAs, base) : null;
  let official: { url: string; score: number } | null = named && new URL(named).hostname.replace(/^www\./, "") !== host ? { url: named, score: 9 } : null;
  for (const a of main.querySelectorAll("a[href]")) {
    const found = absolute(a.getAttribute("href")!, base);
    if (!found) continue;
    const url = unwrap(found);
    const target = new URL(url).hostname.replace(/^www\./, "");
    if (/(facebook|twitter|instagram|linkedin|youtube|whatsapp|telegram|pinterest|reddit|x)\.(com|me|org)$|^t\.me$/.test(target)) continue;
    const label = a.text.replace(/\s+/g, " ").trim();
    const score = (/official (link|website|site|page)|apply (here|now|online)|application (link|portal|form)|رابط التقديم|الموقع الرسمي|للتقديم/i.test(label) ? 4 : /apply|official|register|التقديم|التسجيل/i.test(label) ? 2 : 0)
      + (target !== host ? 1 : 0);
    if (score >= 2 && score > (official?.score ?? 0)) official = { url, score };
  }
  return {
    title: (root.querySelector("h1")?.text || meta("og:title") || root.querySelector("title")?.text || "").replace(/\s+/g, " ").trim().slice(0, 200),
    text: blockText(main).slice(0, 6000),
    officialLink: official?.url ?? null,
    deadline: typeof rawDate === "string" && /^\d{4}-\d\d-\d\d/.test(rawDate) ? rawDate.slice(0, 10) : null,
    organization: typeof org?.name === "string" ? org.name.slice(0, 120) : null,
  };
}
