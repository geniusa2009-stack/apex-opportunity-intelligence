/** JSON API. Every handler runs behind the session and CSRF checks in server.ts. */
import { statSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { aiExtract } from "./ai.js";
import type { App } from "./app.js";
import type { Role } from "./accounts.js";
import type { Row } from "./db.js";
import { now } from "./db.js";
import { CATEGORIES, extract } from "./extract.js";
import { fakes } from "./fake.js";
import { STATES, type State } from "./opportunities.js";
import { chat } from "./cloudflare.js";
import { weeklyRequest } from "./documents.js";
import { officialCheck } from "./verify.js";
import { getSettings, getAiKey, getSecret, setAiKey, setSecret, updateSettings } from "./settings.js";
import { backgroundPrompt } from "./studio.js";

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (ctx: { params: number[]; query: URLSearchParams; body: Body }) => unknown;

const text = (v: unknown, max = 200): string => String(v ?? "").trim().slice(0, max);
const digitsOf = (v: unknown): string => String(v ?? "").replace(/[\s+()-]/g, "");

function folderSize(dir: string): number {
  try {
    return readdirSync(dir, { withFileTypes: true }).reduce((sum, e) => {
      const p = path.join(dir, e.name);
      return sum + (e.isDirectory() ? folderSize(p) : statSync(p).size);
    }, 0);
  } catch {
    return 0;
  }
}

export function createApi(app: App) {
  const { db, accounts, opportunities, publisher, rules, creative, web, documents } = app;
  const changed = (topic: string) => void app.bus.emit("changed", topic);
  const n = (sql: string, ...args: string[]) => Number(db.get(sql, ...args)?.n ?? 0);
  const counter = (name: string) => Number(db.get("SELECT n FROM counters WHERE name=?", name)?.n ?? 0);
  let cpu = { at: Date.now(), usage: process.cpuUsage() };

  let sizes = { at: 0, storage: 0, media: 0 };
  /** walking the data folder on every refresh would be wasted work */
  const usage = () => {
    if (Date.now() - sizes.at > 60_000) sizes = { at: Date.now(), storage: folderSize(app.paths.home), media: folderSize(app.paths.media) };
    return sizes;
  };

  const system = () => {
    const elapsed = Math.max(1, Date.now() - cpu.at);
    const used = process.cpuUsage(cpu.usage);
    const percent = Math.round(((used.user + used.system) / 1000 / elapsed) * 1000) / 10;
    cpu = { at: Date.now(), usage: process.cpuUsage() };
    return {
      rssMB: Math.round(process.memoryUsage.rss() / 1048576),
      cpuPercent: percent,
      uptimeSeconds: Math.round(process.uptime()),
      storageBytes: usage().storage,
      mediaBytes: usage().media,
      aiLastError: db.setting<{ at: string; message: string } | null>("aiLastError", null),
      freeMemoryMB: Math.round(os.freemem() / 1048576),
      node: process.version,
      keyStorage: app.vault.storage,
      dataDir: app.paths.home,
      backups: (() => { try { return readdirSync(app.paths.backups).sort().reverse(); } catch { return []; } })(),
    };
  };

  const sourceRows = () =>
    db.all(`SELECT s.*, a.label AS account,
        (SELECT COUNT(*) FROM messages m WHERE m.source_id=s.id) AS messages,
        (SELECT COUNT(*) FROM opportunities o JOIN messages m ON m.id=o.message_ref WHERE m.source_id=s.id) AS opportunities
      FROM sources s LEFT JOIN accounts a ON a.id=s.account_id ORDER BY s.id`).map((s) => ({
      id: s.id, accountId: s.account_id, account: s.account, jid: s.jid, type: s.type, name: s.name, enabled: Boolean(s.enabled),
      keywords: s.keywords, languages: s.languages, categories: s.categories, lastAt: s.last_at, lastError: s.last_error,
      retries: s.retries, messages: s.messages, opportunities: s.opportunities,
    }));

  const destinationRows = () =>
    db.all("SELECT d.*, a.label AS account FROM destinations d LEFT JOIN accounts a ON a.id=d.account_id ORDER BY d.category, d.name").map((d) => ({
      id: d.id, accountId: d.account_id, account: d.account, jid: d.jid, type: d.type, name: d.name, category: d.category,
      language: d.language, enabled: Boolean(d.enabled), consent: Boolean(d.consent), consentNote: d.consent_note, optedOut: Boolean(d.opted_out),
    }));

  /** Checks that a group, channel or number is reachable from the account. */
  async function resolve(accountId: number, type: string, value: string): Promise<{ jid: string; name: string }> {
    const provider = accounts.provider(accountId);
    if (type === "group") {
      const invite = /chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]+)/.exec(value)?.[1];
      const id = invite ? (await provider.groupByInvite(invite)).id : value;
      const group = (await provider.listGroups()).find((g) => g.id === id);
      if (!group) throw new Error("this account is not in that group; join it from your phone first (the platform never joins)");
      return { jid: group.id, name: group.name };
    }
    if (type === "channel") {
      const invite = /whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/.exec(value)?.[1];
      if (!invite) throw new Error("paste the channel link (https://whatsapp.com/channel/…)");
      const channel = await provider.resolveChannel(invite);
      return { jid: channel.id, name: channel.name };
    }
    if (type === "dm" || type === "contact") {
      const number = digitsOf(value);
      if (!/^\d{8,15}$/.test(number)) throw new Error("enter the number with country code, digits only");
      if (!(await provider.checkNumber(number))) throw new Error("that number is not on WhatsApp");
      return { jid: `${number}@s.whatsapp.net`, name: number };
    }
    throw new Error("unknown type");
  }

  const routes: Array<[string, RegExp, Handler]> = [];
  const on = (method: string, pattern: string, handler: Handler) =>
    routes.push([method, new RegExp("^" + pattern.replace(/:id/g, "(\\d+)") + "$"), handler]);

  on("GET", "/api/overview", () => ({
    accounts: { total: n("SELECT COUNT(*) n FROM accounts"), connected: n("SELECT COUNT(*) n FROM accounts WHERE state='connected'") },
    sources: { total: n("SELECT COUNT(*) n FROM sources"), active: n("SELECT COUNT(*) n FROM sources WHERE enabled=1") },
    messages: n("SELECT COUNT(*) n FROM messages"),
    opportunities: n("SELECT COUNT(*) n FROM opportunities"),
    duplicatesPrevented: counter("duplicate_opportunities") + counter("duplicate_messages"),
    awaitingReview: n("SELECT COUNT(*) n FROM opportunities WHERE state IN ('needs_verification','ready_for_review')"),
    queue: n("SELECT COUNT(*) n FROM jobs WHERE status IN ('queued','paused','sending')"),
    sent: n("SELECT COUNT(*) n FROM jobs WHERE status='sent'"),
    failed: n("SELECT COUNT(*) n FROM jobs WHERE status IN ('failed','unknown')"),
    states: db.all("SELECT state, COUNT(*) n FROM opportunities GROUP BY state"),
    categories: db.all("SELECT category, COUNT(*) n FROM opportunities GROUP BY category ORDER BY n DESC"),
    daily: db.all("SELECT substr(collected_at,1,10) AS day, COUNT(*) n FROM messages GROUP BY day ORDER BY day DESC LIMIT 14").reverse(),
    sourcePerformance: sourceRows().map((s) => ({ name: s.name, messages: s.messages, opportunities: s.opportunities })),
    connections: db.all("SELECT e.ts, e.event, e.detail, a.label FROM connection_events e LEFT JOIN accounts a ON a.id=e.account_id ORDER BY e.id DESC LIMIT 12"),
    emergencyStop: getSettings(db).emergencyStop,
    system: system(),
  }));
  on("GET", "/api/system", () => ({ ...system(), integrity: db.get("PRAGMA quick_check")?.quick_check, errors: db.all("SELECT name, last_error, retries FROM sources WHERE last_error IS NOT NULL") }));
  on("POST", "/api/system/backup", () => ({ file: db.backup(app.paths.backups) }));

  on("GET", "/api/accounts", () => accounts.list());
  on("POST", "/api/accounts", async ({ body }) => {
    const id = await accounts.add(text(body.label, 60), body.role as Role);
    db.audit("admin", "account.added", `account ${id}`);
    return { id };
  });
  const act = (name: string, run: (id: number) => unknown) =>
    on("POST", `/api/accounts/:id/${name}`, async ({ params }) => {
      await run(params[0]!);
      db.audit("admin", `account.${name}`, `account ${params[0]}`);
      return { ok: true };
    });
  act("connect", (id) => accounts.connect(id));
  act("disconnect", (id) => accounts.disconnect(id));
  act("replace", (id) => accounts.replace(id));
  act("cancel-replace", (id) => accounts.cancelReplace(id));
  act("primary", (id) => accounts.update(id, { primary: true }));
  on("PATCH", "/api/accounts/:id", ({ params, body }) => (accounts.update(params[0]!, { label: body.label, role: body.role }), { ok: true }));
  on("DELETE", "/api/accounts/:id", async ({ params, body }) => {
    if (body.confirm !== "remove") throw new Error("confirmation required");
    await accounts.remove(params[0]!);
    db.audit("admin", "account.removed", `account ${params[0]}`);
    return { ok: true };
  });
  on("GET", "/api/accounts/:id/discover", async ({ params }) => {
    const id = params[0]!;
    let groups: Array<{ id: string; name: string }> = [];
    let error: string | null = null;
    try {
      groups = await accounts.provider(id).listGroups();
      db.audit("admin", "discovery", `account ${id}: ${groups.length} group(s)`);
    } catch (e) {
      error = (e as Error).message;
    }
    return {
      groups,
      chats: db.all("SELECT jid AS id, name FROM contacts WHERE account_id=? ORDER BY name LIMIT 500", id),
      error,
    };
  });
  on("GET", "/api/contacts", () => db.all("SELECT c.jid, c.name, c.account_id AS accountId, a.label AS account FROM contacts c JOIN accounts a ON a.id=c.account_id ORDER BY c.name LIMIT 1000"));

  on("GET", "/api/sources", sourceRows);
  on("POST", "/api/sources", async ({ body }) => {
    const accountId = Number(body.accountId);
    if (accounts.row(accountId).role === "publish") throw new Error("this account is for publishing only");
    const type = body.type === "contact" ? "dm" : String(body.type);
    const found = await resolve(accountId, type, text(body.value));
    // an imported source with the same chat is adopted rather than duplicated
    const imported = db.get("SELECT id FROM sources WHERE jid=? AND account_id IS NULL", found.jid);
    const name = text(body.name, 80) || found.name;
    const id = imported
      ? (db.run("UPDATE sources SET account_id=?, name=?, enabled=1, last_error=NULL WHERE id=?", accountId, name, imported.id), imported.id as number)
      : db.run("INSERT INTO sources (account_id, jid, type, name, created_at) VALUES (?,?,?,?,?)", accountId, found.jid, type, name, now()).id;
    db.audit("admin", "source.added", `${type} ${name}`);
    if (type === "channel") void accounts.connect(accountId);
    changed("sources");
    return { id };
  });
  on("PATCH", "/api/sources/:id", ({ params, body }) => {
    const id = params[0]!;
    const source = db.get("SELECT * FROM sources WHERE id=?", id);
    if (!source) throw new Error("source not found");
    for (const key of ["name", "keywords", "languages", "categories"] as const) {
      if (typeof body[key] === "string") db.run(`UPDATE sources SET ${key}=? WHERE id=?`, text(body[key], 500), id);
    }
    if (typeof body.enabled === "boolean") {
      if (body.enabled && !source.account_id) throw new Error("add this source again with an account first");
      db.run("UPDATE sources SET enabled=? WHERE id=?", body.enabled ? 1 : 0, id);
    }
    db.audit("admin", "source.updated", `source ${id}`);
    changed("sources");
    return { ok: true };
  });
  on("DELETE", "/api/sources/:id", ({ params }) => {
    db.run("DELETE FROM sources WHERE id=?", params[0]!);
    db.audit("admin", "source.removed", `source ${params[0]}; collected data kept`);
    changed("sources");
    return { ok: true };
  });
  on("POST", "/api/sources/:id/import", async ({ params }) => {
    const source = db.get("SELECT * FROM sources WHERE id=?", params[0]!);
    if (!source?.account_id) throw new Error("this source has no account");
    const provider = accounts.provider(source.account_id);
    if (source.type === "channel") {
      const fetched = await provider.recentChannelPosts(source.jid, 50);
      db.audit("admin", "history.fetched", `source ${source.id}: ${fetched} post(s)`);
      return { fetched };
    }
    const oldest = db.get("SELECT message_id, ts FROM messages WHERE source_id=? ORDER BY ts LIMIT 1", source.id);
    if (!oldest) throw new Error("older messages can be requested only after one message has been collected");
    await provider.requestHistory(source.jid, oldest.message_id, oldest.ts * 1000, 50);
    db.audit("admin", "history.requested", `source ${source.id}`);
    return { requested: true };
  });

  on("GET", "/api/messages", () =>
    db.all("SELECT id, source_name AS source, source_type AS type, ts, via, text, processed, media_status AS media FROM messages ORDER BY ts DESC LIMIT 200"));
  on("POST", "/api/messages/reprocess", async () => {
    db.run("UPDATE messages SET processed='pending' WHERE processed IN ('pending','error','not_opportunity','filtered')");
    await app.ingest.kick();
    return { ok: true };
  });

  on("GET", "/api/meta", () => ({ states: STATES, categories: CATEGORIES, simulated: app.simulated }));
  on("GET", "/api/opportunities", ({ query }) =>
    opportunities.list({
      state: query.get("state") ?? "", category: query.get("category") ?? "", q: query.get("q") ?? "",
      source: query.get("source") ?? "", sort: query.get("sort") ?? "",
    }));
  on("GET", "/api/opportunities/:id", ({ params }) => opportunities.detail(params[0]!));
  on("PATCH", "/api/opportunities/:id", ({ params, body }) => opportunities.edit(params[0]!, body));
  on("POST", "/api/opportunities/:id/state", ({ params, body }) => (opportunities.setState(params[0]!, body.state as State), db.audit("admin", "opportunity.state", `#${params[0]} ${body.state}`), changed("opportunities"), { ok: true }));
  on("POST", "/api/opportunities/:id/verify", ({ params, body }) => (opportunities.verify(params[0]!, Boolean(body.verified)), { ok: true }));
  on("POST", "/api/opportunities/:id/check", async ({ params }) => {
    const found = await officialCheck(app.fetcher, opportunities.get(params[0]!));
    db.audit("admin", "opportunity.checked", `#${params[0]} ${found.kind}`);
    return found;
  });
  on("POST", "/api/opportunities/bulk", ({ body }) => {
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).slice(0, 200);
    for (const id of ids) opportunities.setState(id, body.state as State);
    db.audit("admin", "opportunity.bulk", `${ids.length} → ${body.state}`);
    changed("opportunities");
    return { updated: ids.length };
  });
  on("POST", "/api/opportunities/merge", ({ body }) => (opportunities.merge(Number(body.into), Number(body.from)), changed("opportunities"), { ok: true }));
  on("POST", "/api/opportunities/:id/not-duplicate", ({ params, body }) => (opportunities.dismissSuggestion(params[0]!, Number(body.other)), changed("opportunities"), { ok: true }));
  on("GET", "/api/opportunities/:id/preview", ({ params, query }) => ({ body: publisher.preview(params[0]!, query.get("lang") === "en" ? "en" : "ar") }));

  on("GET", "/api/destinations", destinationRows);
  on("POST", "/api/destinations", async ({ body }) => {
    const accountId = Number(body.accountId);
    if (!accounts.canPublish(accountId)) throw new Error("choose an account with the publishing role");
    const type = String(body.type);
    if (type === "contact" && (!body.consent || !text(body.consentNote))) throw new Error("record how and when the contact agreed to receive posts");
    const found = await resolve(accountId, type, text(body.value));
    const { id } = db.run(
      "INSERT INTO destinations (account_id, jid, type, name, category, language, consent, consent_note, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      accountId, found.jid, type, text(body.name, 80) || found.name, text(body.category, 40), body.language === "en" ? "en" : "ar",
      body.consent ? 1 : 0, text(body.consentNote, 300), now(),
    );
    db.audit("admin", "destination.added", `${type} #${id}`);
    changed("publishing");
    return { id };
  });
  on("PATCH", "/api/destinations/:id", ({ params, body }) => {
    const id = params[0]!;
    if (typeof body.enabled === "boolean") db.run("UPDATE destinations SET enabled=? WHERE id=?", body.enabled ? 1 : 0, id);
    if (typeof body.category === "string") db.run("UPDATE destinations SET category=? WHERE id=?", text(body.category, 40), id);
    if (body.optedOut === true) db.run("UPDATE destinations SET opted_out=1 WHERE id=?", id);
    db.audit("admin", "destination.updated", `destination ${id}`);
    changed("publishing");
    return { ok: true };
  });
  on("DELETE", "/api/destinations/:id", ({ params }) => {
    db.run("UPDATE jobs SET status='cancelled', error='destination removed' WHERE destination_id=? AND status IN ('queued','paused')", params[0]!);
    db.run("DELETE FROM destinations WHERE id=?", params[0]!);
    db.audit("admin", "destination.removed", `destination ${params[0]}`);
    changed("publishing");
    return { ok: true };
  });

  on("GET", "/api/jobs", () =>
    db.all(`SELECT j.id, j.status, j.scheduled_at AS scheduledAt, j.sent_at AS sentAt, j.attempts, j.error, j.body, j.opportunity_id AS opportunityId,
      o.title, d.name AS destination, a.label AS account FROM jobs j LEFT JOIN opportunities o ON o.id=j.opportunity_id
      LEFT JOIN destinations d ON d.id=j.destination_id LEFT JOIN accounts a ON a.id=j.account_id ORDER BY j.id DESC LIMIT 200`));
  on("POST", "/api/publish", ({ body }) => {
    if (body.confirm !== true) throw new Error("confirm the preview first");
    return publisher.enqueue({
      opportunityId: Number(body.opportunityId), destinationIds: (body.destinationIds as number[]).map(Number),
      body: body.body, image: body.image !== false, scheduledAt: body.scheduledAt || undefined, actor: "admin",
    });
  });
  on("POST", "/api/jobs/:id/pause", ({ params }) => (publisher.action(params[0]!, "pause"), { ok: true }));
  for (const name of ["resume", "cancel", "retry"] as const) {
    on("POST", `/api/jobs/:id/${name}`, ({ params, body }) => (publisher.action(params[0]!, name, Boolean(body.confirmDuplicateRisk)), { ok: true }));
  }
  on("POST", "/api/emergency-stop", ({ body }) => {
    const stop = body.stop !== false;
    updateSettings(db, { emergencyStop: stop });
    db.audit("admin", stop ? "publishing.stopped" : "publishing.released");
    changed("publishing");
    return { emergencyStop: stop };
  });

  on("GET", "/api/rules", () => rules.list());
  on("POST", "/api/rules", ({ body }) => {
    const id = rules.save(body as Parameters<typeof rules.save>[0]);
    db.audit("admin", "rule.saved", `rule ${id}`);
    return { id };
  });
  on("POST", "/api/rules/dry-run", ({ body }) => rules.dryRun(body.conditions ?? {}, body.actions ?? {}));
  on("DELETE", "/api/rules/:id", ({ params }) => (db.run("DELETE FROM rules WHERE id=?", params[0]!), db.audit("admin", "rule.removed", `rule ${params[0]}`), { ok: true }));

  on("GET", "/api/audit", () => ({
    audit: db.all("SELECT ts, actor, action, detail FROM audit ORDER BY id DESC LIMIT 300"),
    connections: db.all("SELECT e.ts, e.event, e.detail, a.label FROM connection_events e LEFT JOIN accounts a ON a.id=e.account_id ORDER BY e.id DESC LIMIT 100"),
  }));
  on("GET", "/api/settings", () => ({ ...getSettings(db), aiKeySet: Boolean(getAiKey(db, app.vault)) }));
  on("PATCH", "/api/settings", ({ body }) => {
    const { aiKey, ...rest } = body;
    delete rest.aiKeySet;
    delete rest.emergencyStop; // only the stop/release control changes it
    const settings = updateSettings(db, rest);
    if (typeof aiKey === "string") setAiKey(db, app.vault, aiKey.trim());
    db.audit("admin", "settings.updated", Object.keys(rest).join(", "));
    return settings;
  });

  /** One synthetic post through the configured provider, so a key or model can be checked. */
  on("POST", "/api/settings/ai-test", async () => {
    const s = getSettings(db);
    if (s.aiProvider === "none") throw new Error("choose a provider and save first");
    const sample = "Test post: APEX sample scholarship, fully funded. Ages 17 to 21. Deadline: 5 March 2027. https://example.org/sample";
    const started = Date.now();
    const out = await aiExtract({ provider: s.aiProvider, model: s.aiModel, baseUrl: s.aiBaseUrl, apiKey: getAiKey(db, app.vault) }, sample, extract(sample));
    db.audit("admin", "ai.test", `${s.aiProvider} ${s.aiModel}: ok`);
    db.setSetting("aiLastError", null);
    return { milliseconds: Date.now() - started, title: out.title, deadline: out.deadline, category: out.category };
  });

  on("GET", "/api/studio", () => ({
    ...creative.status(),
    guides: documents.available,
    weekly: documents.get(0),
    items: opportunities.list({ limit: 100 }).map((o) => ({ guide: documents.get(o.id), id: o.id, title: o.title, state: o.state, poster: Boolean(creative.posterFile(o.id)), draft: creative.draft(o.id) })),
  }));
  on("POST", "/api/studio/:id/generate", ({ params, body }) => {
    const kind = body.kind === "write" ? "write" : "poster";
    if (kind === "write" && !creative.configured()) throw new Error("connect Cloudflare first");
    creative.enqueue(kind, params[0]!);
    void creative.tick();
    return { queued: true };
  });
  on("POST", "/api/studio/:id/guide", ({ params }) => {
    if (params[0]) opportunities.get(params[0]);
    else weeklyRequest(opportunities.list({ limit: 500 })); // says now what is missing
    if (!documents.available) throw new Error("APEX ONE is not installed on this server");
    documents.build(params[0]!).catch((error: unknown) => app.logger.warn("guide_failed", { error }));
    db.audit("admin", "guide.requested", `#${params[0]}`);
    return { started: true };
  });
  on("POST", "/api/studio/:id/guide/approve", ({ params }) => (documents.approve(params[0]!), db.audit("admin", "guide.approved", `#${params[0]}`), { ok: true }));
  on("POST", "/api/studio/:id/draft", ({ params, body }) => (creative.saveDraft(params[0]!, String(body.body ?? "")), db.audit("admin", "draft.saved", `#${params[0]}`), { ok: true }));
  on("GET", "/api/studio/:id/prompt", ({ params }) => ({ prompt: backgroundPrompt(opportunities.get(params[0]!)) + " Portrait 4:5." }));
  on("POST", "/api/studio/:id/upload", async ({ params, body }) => {
    await creative.store(params[0]!, Buffer.from(String(body.data ?? ""), "base64"), "uploaded");
    db.audit("admin", "poster.uploaded", `#${params[0]}`);
    return { ok: true };
  });
  on("POST", "/api/studio/jobs/:id/retry", ({ params }) => (creative.retry(params[0]!), { ok: true }));
  on("POST", "/api/studio/cloudflare", async ({ body }) => {
    const s = getSettings(db);
    const token = text(body.token, 200) || getSecret(db, app.vault, "cfToken");
    const accountId = text(body.accountId, 40) || s.cfAccountId;
    await chat({ accountId, token, api: process.env.APEX_CF_API }, s.cfTextModel, "Reply with OK.", "ping");
    updateSettings(db, { cfAccountId: accountId });
    setSecret(db, app.vault, "cfToken", token);
    db.audit("admin", "cloudflare.connected");
    return { ok: true };
  });
  on("DELETE", "/api/studio/cloudflare", () => {
    setSecret(db, app.vault, "cfToken", "");
    updateSettings(db, { cfAccountId: "", ...(getSettings(db).aiProvider === "cloudflare" ? { aiProvider: "none" } : {}) });
    db.audit("admin", "cloudflare.disconnected");
    return { ok: true };
  });

  on("GET", "/api/web", () => web.list());
  on("POST", "/api/web", ({ body }) => {
    const id = web.save(body);
    db.audit("admin", "web.added", `#${id}`);
    changed("web");
    return { id };
  });
  on("PATCH", "/api/web/:id", ({ params, body }) => (web.save(body, params[0]!), db.audit("admin", "web.updated", `#${params[0]}`), changed("web"), { ok: true }));
  on("DELETE", "/api/web/:id", ({ params }) => (web.remove(params[0]!), db.audit("admin", "web.removed", `#${params[0]}; opportunities kept`), changed("web"), { ok: true }));
  on("GET", "/api/web/:id", ({ params }) => web.detail(params[0]!));
  on("POST", "/api/web/:id/test", async ({ params }) => {
    const source = web.source(params[0]!);
    const found = await web.discover(source.listing_url || source.url, source.method);
    return { method: found.method, found: found.links.length };
  });
  on("POST", "/api/web/:id/preview", ({ params }) => web.preview(params[0]!));
  on("POST", "/api/web/:id/collect", ({ params }) => web.collect(params[0]!));

  if (app.simulated) {
    on("POST", "/api/test/message", ({ body }) => {
      const handle = fakes.get(accounts.row(Number(body.accountId)).auth_ns);
      handle?.emit({ key: { remoteJid: body.jid, id: body.id, fromMe: false }, message: { conversation: body.text }, messageTimestamp: Math.floor(Date.now() / 1000) });
      return { ok: Boolean(handle) };
    });
  }

  return {
    match(method: string, pathname: string): { handler: Handler; params: number[] } | undefined {
      for (const [m, pattern, handler] of routes) {
        const found = m === method && pattern.exec(pathname);
        if (found) return { handler, params: found.slice(1).map(Number) };
      }
      return undefined;
    },
    poster: (id: number) => creative.posterFile(id),
    guide: (id: number) => documents.file(id),
    media(messageRef: number): Row | undefined {
      return db.get("SELECT media_path, media_mime, media_name FROM messages WHERE id=? AND media_status='stored'", messageRef);
    },
  };
}
