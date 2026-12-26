/**
 * The only way the platform reads websites. Public http(s) on standard ports
 * only; every DNS answer and redirect hop is checked, so a site cannot point
 * the collector at this machine or its network.
 */
import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

export const USER_AGENT = "APEXDiscoverBot/1.0 (opportunity monitoring)";
const AGENT_TOKEN = "apexdiscoverbot";

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) {
  blocked.addSubnet(net, bits, "ipv4");
}
// IPv4-mapped (::ffff:0:0/96) is matched against the IPv4 rules by BlockList itself
for (const [net, bits] of [["::", 127], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) {
  blocked.addSubnet(net, bits, "ipv6");
}

export const isPublicAddress = (address: string): boolean => {
  const family = isIP(address);
  return family !== 0 && !blocked.check(address, family === 4 ? "ipv4" : "ipv6");
};

export interface Response {
  status: number;
  url: string;
  type: string;
  body: string;
  etag: string | null;
  lastModified: string | null;
}

export interface FetchOptions {
  etag?: string | null;
  lastModified?: string | null;
  maxBytes?: number;
}

export interface Fetcher {
  get(url: string, options?: FetchOptions): Promise<Response>;
  allowed(url: string): Promise<boolean>;
  sitemaps(url: string): Promise<string[]>;
}

/** Longest matching rule wins; a group naming this bot replaces the `*` group. */
export function robotsRules(text: string): { allows: (path: string) => boolean; sitemaps: string[] } {
  const groups: Array<{ agents: string[]; rules: Array<[boolean, string]> }> = [];
  const sitemaps: string[] = [];
  let open = false;
  for (const raw of text.split("\n")) {
    const m = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(raw.replace(/#.*/, ""));
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!;
    if (key === "sitemap") sitemaps.push(value);
    else if (key === "user-agent") {
      if (!open) groups.push({ agents: [], rules: [] });
      open = true;
      groups[groups.length - 1]!.agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && groups.length) {
      open = false;
      if (value) groups[groups.length - 1]!.rules.push([key === "allow", value]);
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && AGENT_TOKEN.includes(a)));
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);
  const matches = (pattern: string, path: string): boolean => {
    const source = pattern.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\$(?!$)/g, "\\$");
    return new RegExp("^" + source).test(path);
  };
  return {
    sitemaps,
    allows(path) {
      const hit = rules.filter(([, p]) => matches(p, path)).sort((a, b) => b[1].length - a[1].length || Number(b[0]) - Number(a[0]))[0];
      return hit ? hit[0] : true;
    },
  };
}

/** `insecure` exists for tests against a local server only. */
export function createFetcher(options: { insecure?: boolean; delayMs?: number } = {}): Fetcher {
  const robots = new Map<string, { at: number; rules: ReturnType<typeof robotsRules> }>();
  const nextSlot = new Map<string, number>();
  const delay = options.delayMs ?? 2500;

  const check = (url: string): URL => {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only http and https addresses");
    if (u.username || u.password) throw new Error("addresses with credentials are not allowed");
    if (!options.insecure) {
      if (u.port) throw new Error("only the standard web ports");
      if (isIP(host) ? !isPublicAddress(host) : !host.includes(".") || /\.(local|internal|localhost|home\.arpa)$/i.test(host)) throw new Error("private addresses are blocked");
    }
    return u;
  };

  const guardedLookup: LookupFunction = (hostname, opts, callback) => {
    dnsLookup(hostname, { all: true }, (error, addresses) => {
      if (error) return callback(error, "", 4);
      if (!options.insecure && !addresses.every((a) => isPublicAddress(a.address))) return callback(new Error("private addresses are blocked"), "", 4);
      if (opts.all) return (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
      callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };

  const throttle = async (host: string): Promise<void> => {
    const at = Math.max(Date.now(), nextSlot.get(host) ?? 0);
    nextSlot.set(host, at + delay);
    if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
  };

  const once = async (u: URL, o: FetchOptions) => {
    await throttle(u.host);
    const max = o.maxBytes ?? 2 * 1024 * 1024;
    return new Promise<Response & { location: string | null }>((resolve, reject) => {
      const request = (u.protocol === "https:" ? https : http).get(u, {
        lookup: guardedLookup,
        headers: {
          "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,application/xml,application/rss+xml,application/atom+xml;q=0.9,*/*;q=0.5",
          "accept-encoding": "gzip, deflate, br",
          ...(o.etag ? { "if-none-match": o.etag } : {}), ...(o.lastModified ? { "if-modified-since": o.lastModified } : {}),
        },
        signal: AbortSignal.timeout(20_000),
      }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > max) request.destroy(new Error("page is too large"));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            let data: Buffer = Buffer.concat(chunks);
            const encoding = res.headers["content-encoding"];
            const limit = { maxOutputLength: max * 4 };
            if (data.length && encoding === "gzip") data = gunzipSync(data, limit);
            else if (data.length && encoding === "br") data = brotliDecompressSync(data, limit);
            else if (data.length && encoding === "deflate") data = inflateSync(data, limit);
            const type = String(res.headers["content-type"] ?? "");
            const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? "utf-8";
            let body: string;
            try {
              body = new TextDecoder(charset).decode(data);
            } catch {
              body = data.toString("utf8");
            }
            resolve({
              status: res.statusCode ?? 0, url: u.href, type, body, location: res.headers.location ?? null,
              etag: res.headers.etag ?? null, lastModified: res.headers["last-modified"] ?? null,
            });
          } catch (error) {
            reject(error as Error);
          }
        });
      });
      request.on("error", reject);
    });
  };

  const follow = async (url: string, o: FetchOptions, obey: boolean): Promise<Response> => {
    let u = check(url);
    for (let hop = 0; hop < 5; hop++) {
      if (obey && !(await allowed(u.href))) throw new Error("the site's robots.txt does not allow this page");
      const res = await once(u, o);
      if (![301, 302, 303, 307, 308].includes(res.status) || !res.location) return res;
      u = check(new URL(res.location, u).href);
    }
    throw new Error("too many redirects");
  };

  const rulesFor = async (url: string) => {
    const u = check(url);
    const cached = robots.get(u.origin);
    if (cached && Date.now() - cached.at < 3_600_000) return cached.rules;
    const res = await follow(u.origin + "/robots.txt", { maxBytes: 500_000 }, false);
    // a missing file allows everything; a failing server means "do not crawl now"
    if (res.status >= 500 || res.status === 429) throw new Error(`robots.txt unavailable (HTTP ${res.status})`);
    const rules = robotsRules(res.status === 200 ? res.body : "");
    robots.set(u.origin, { at: Date.now(), rules });
    return rules;
  };

  const allowed = async (url: string): Promise<boolean> => {
    const u = new URL(url);
    return (await rulesFor(url)).allows(u.pathname + u.search);
  };

  return {
    get: (url, o = {}) => follow(url, o, true),
    allowed,
    sitemaps: async (url) => (await rulesFor(url)).sitemaps,
  };
}
