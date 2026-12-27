/** Wires the subsystems together; used by the server and by tests. */
import { EventEmitter } from "node:events";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, truncateSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

import { Accounts } from "./accounts.js";
import { Creative } from "./creative.js";
import { apexOneRunner, Documents, type Runner } from "./documents.js";
import { Db, now, paths, type Paths, type Row } from "./db.js";
import { fakeProvider } from "./fake.js";
import { createIngest, language } from "./ingest.js";
import { createLogger, type Logger } from "./logger.js";
import { Opportunities } from "./opportunities.js";
import { baileysProvider } from "./provider.js";
import { Publisher } from "./publisher.js";
import { Rules } from "./rules.js";
import { openVault, type Vault } from "./secrets.js";
import { Web } from "./web/engine.js";
import { createFetcher, type Fetcher } from "./web/fetch.js";
import { getAiKey, getSecret, getSettings } from "./settings.js";

export interface App {
  paths: Paths;
  db: Db;
  vault: Vault;
  logger: Logger;
  simulated: boolean;
  bus: EventEmitter;
  accounts: Accounts;
  ingest: ReturnType<typeof createIngest>;
  opportunities: Opportunities;
  publisher: Publisher;
  rules: Rules;
  creative: Creative;
  web: Web;
  documents: Documents;
  fetcher: Fetcher;
  start(): Promise<void>;
  stop(): void;
}

export function createApp(options: { home?: string; simulated?: boolean; logger?: Logger; fetcher?: Fetcher; guideRunner?: Runner | null } = {}): App {
  const p = paths(options.home);
  mkdirSync(p.home, { recursive: true, mode: 0o700 });
  mkdirSync(p.media, { recursive: true, mode: 0o700 });
  const simulated = options.simulated ?? process.env.APEX_PROVIDER === "fake";
  const logger = options.logger ?? createLogger();
  const db = new Db(p.db);
  const vault = openVault(p.key);
  const bus = new EventEmitter();
  const changed = (topic: string) => void bus.emit("changed", topic);
  const timers: NodeJS.Timeout[] = [];

  const watch = (accountId: number): void => {
    for (const source of db.all("SELECT * FROM sources WHERE enabled=1 AND type='channel' AND account_id=?", accountId)) {
      void watchChannel(accountId, source.id as number);
    }
  };

  /** Keeps one channel subscribed and catches up on recent posts. */
  const watchChannel = async (accountId: number, sourceId: number): Promise<void> => {
    const source = db.get("SELECT * FROM sources WHERE id=? AND enabled=1 AND account_id=?", sourceId, accountId);
    if (!source) return;
    let next = getSettings(db).channelPollMinutes * 60_000;
    try {
      const provider = accounts.provider(accountId);
      await provider.watchChannel(source.jid);
      await provider.recentChannelPosts(source.jid, 20);
      db.run("UPDATE sources SET last_error=NULL, retries=0 WHERE id=?", sourceId);
    } catch (error) {
      db.run("UPDATE sources SET last_error=?, retries=retries+1 WHERE id=?", String((error as Error).message).slice(0, 200), sourceId);
      next = Math.min(next * 2, 30 * 60_000);
    }
    changed("sources");
    accounts.schedule(accountId, next, () => void watchChannel(accountId, sourceId));
  };

  const accounts: Accounts = new Accounts(db, vault, simulated ? fakeProvider : baileysProvider, logger, {
    message: (accountId, message, via) => {
      try {
        ingest.handle(accountId, message, via);
      } catch (error) {
        logger.error("handler_failed", { error });
      }
    },
    opened: (accountId) => {
      watch(accountId);
      // counts only: a record that discovery works, without storing chat names here
      void accounts
        .provider(accountId)
        .listGroups()
        .then((groups) => db.audit("system", "account.visible", `account ${accountId}: ${groups.length} group(s)`))
        .catch((error: unknown) => logger.warn("group_discovery_failed", { error }));
      void ingest.kick();
    },
    changed,
  });

  const opportunities: Opportunities = new Opportunities({
    db,
    logger,
    ai: () => {
      const s = getSettings(db);
      return s.aiProvider === "cloudflare"
        ? { provider: s.aiProvider, model: s.cfTextModel, baseUrl: s.cfAccountId, apiKey: getSecret(db, vault, "cfToken") }
        : { provider: s.aiProvider, model: s.aiModel, baseUrl: s.aiBaseUrl, apiKey: getAiKey(db, vault) };
    },
    onCreated: (id) => {
      try {
        rules.apply(id);
        if (getSettings(db).autoPrepare) {
          creative.enqueue("write", id);
          creative.enqueue("poster", id);
        }
      } catch (error) {
        logger.error("rule_failed", { error });
      }
    },
  });
  const creative: Creative = new Creative(db, opportunities, path.join(p.media, "posters"),
    () => ({ accountId: getSettings(db).cfAccountId, token: getSecret(db, vault, "cfToken"), api: process.env.APEX_CF_API }), logger, changed);
  const publisher = new Publisher(db, accounts, opportunities, logger, changed);
  const rules: Rules = new Rules(db, opportunities, publisher);
  const ingest: ReturnType<typeof createIngest> = createIngest({
    db,
    logger,
    mediaDir: p.media,
    maxMediaBytes: () => getSettings(db).maxMediaMB * 1024 * 1024,
    process: (ref) => opportunities.process(ref),
    changed,
  });

  const fetcher = options.fetcher ?? createFetcher();
  const web = new Web({ db, fetcher, logger, kick: () => ingest.kick(), changed });
  const documents = new Documents(db, opportunities, path.join(p.media, "docs"),
    options.guideRunner !== undefined ? options.guideRunner : apexOneRunner(process.env.APEX_ONE_HOME ?? path.join(path.dirname(p.media), "apex-one")),
    (url) => web.checkLink(url), logger, changed);

  const backupDaily = (): void => {
    const last = db.setting<string>("lastBackup", "");
    if (!last || Date.now() - Date.parse(last) > 86_400_000) {
      db.backup(p.backups);
      db.setSetting("lastBackup", now());
    }
  };

  return {
    paths: p, db, vault, logger, simulated, bus, accounts, ingest, opportunities, publisher, rules, creative, web, documents, fetcher,
    async start() {
      db.run("UPDATE accounts SET state='disconnected'");
      for (const m of db.all("SELECT id, media_path FROM messages WHERE media_path IS NOT NULL")) {
        const local = path.join(p.media, path.basename(String(m.media_path)));
        if (!existsSync(String(m.media_path)) && existsSync(local)) db.run("UPDATE messages SET media_path=? WHERE id=?", local, m.id);
      }
      backupDaily();
      timers.push(setInterval(() => void publisher.tick().catch((error: unknown) => logger.error("publisher", { error })), 3_000));
      timers.push(setInterval(() => void creative.tick().catch((error: unknown) => logger.error("creative", { error })), 5_000));
      timers.push(setInterval(() => void web.tick().catch((error: unknown) => logger.error("web", { error })), 30_000));
      timers.push(setInterval(backupDaily, 3_600_000));
      // the log file is open in append mode, so copy-and-truncate is safe
      timers.push(setInterval(() => {
        if (existsSync(p.log) && statSync(p.log).size > 5 * 1024 * 1024) {
          copyFileSync(p.log, p.log + ".1");
          truncateSync(p.log, 0);
        }
      }, 3_600_000));
      void ingest.kick();
      await accounts.startAll();
    },
    stop() {
      timers.forEach(clearInterval);
      accounts.stopAll();
    },
  };
}

/** Read-only import of a Phase 1 collector export (messages.json). */
export function importExport(app: App, file: string): { imported: number; skipped: number } {
  const records = JSON.parse(readFileSync(file, "utf8")) as Row[];
  let imported = 0;
  let skipped = 0;
  for (const r of records) {
    let media: string | null = null;
    if (r.media?.status === "stored" && existsSync(r.media.path)) {
      media = path.join(app.paths.media, path.basename(r.media.path));
      copyFileSync(r.media.path, media);
    }
    let source = app.db.get("SELECT id FROM sources WHERE jid=?", r.source_id)?.id as number | undefined;
    source ??= app.db.run(
      "INSERT INTO sources (account_id, jid, type, name, enabled, last_error, created_at) VALUES (NULL,?,?,?,0,'imported; assign an account to collect',?)",
      r.source_id, r.source_type, r.source_name, now(),
    ).id;
    const text = String(r.text ?? "");
    const result = app.db.run(
      `INSERT OR IGNORE INTO messages (source_jid, message_id, source_id, account_id, source_name, source_type, ts, collected_at, via,
         text, content_hash, media_kind, media_mime, media_name, media_path, media_status)
       VALUES (?,?,?,NULL,?,?,?,?,'import',?,?,?,?,?,?,?)`,
      r.source_id, r.message_id, source, r.source_name, r.source_type, Math.floor(Date.parse(r.original_timestamp) / 1000),
      r.collected_at, text, createHash("sha256").update(JSON.stringify([text, null])).digest("hex"),
      r.media?.kind ?? null, r.media?.mime_type ?? null, r.media?.file_name ?? null, media, media ? "stored" : null,
    );
    if (result.changes) imported++;
    else skipped++;
  }
  app.db.audit("admin", "import", `${imported} message(s); language ${language(records[0]?.text ?? "")}`);
  return { imported, skipped };
}
