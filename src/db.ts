/** One SQLite database (WAL) for all persistent state. */
import { chmodSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export interface Paths {
  home: string;
  db: string;
  media: string;
  backups: string;
  exports: string;
  log: string;
  lock: string;
  key: string;
}

export function paths(home = process.env.APEX_HOME || path.join(os.homedir(), ".apex-opportunity-intelligence")): Paths {
  const at = (...p: string[]) => path.join(home, ...p);
  return {
    home,
    db: at("data", "platform.db"),
    media: at("media"),
    backups: at("backups"),
    exports: at("exports"),
    log: at("logs", "server.log"),
    lock: at("server.pid"),
    key: at("master.key"),
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admin (id INTEGER PRIMARY KEY CHECK (id=1), salt TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS web_sessions (token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, role TEXT NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0,
  phone TEXT, name TEXT, auth_ns TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'disconnected', detail TEXT, last_activity TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auth_state (ns TEXT NOT NULL, key TEXT NOT NULL, value BLOB NOT NULL, PRIMARY KEY (ns, key));
CREATE TABLE IF NOT EXISTS connection_events (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, account_id INTEGER, event TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER, jid TEXT NOT NULL, type TEXT NOT NULL, name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, keywords TEXT NOT NULL DEFAULT '', languages TEXT NOT NULL DEFAULT '',
  categories TEXT NOT NULL DEFAULT '', last_at TEXT, last_error TEXT, retries INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, UNIQUE (account_id, jid));
CREATE TABLE IF NOT EXISTS contacts (account_id INTEGER NOT NULL, jid TEXT NOT NULL, name TEXT, PRIMARY KEY (account_id, jid));
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_jid TEXT NOT NULL, message_id TEXT NOT NULL, source_id INTEGER, account_id INTEGER,
  source_name TEXT NOT NULL, source_type TEXT NOT NULL, ts INTEGER NOT NULL, collected_at TEXT NOT NULL, via TEXT NOT NULL,
  text TEXT NOT NULL, content_hash TEXT NOT NULL, media_kind TEXT, media_mime TEXT, media_name TEXT, media_path TEXT,
  media_status TEXT, media_descriptor TEXT, attempts INTEGER NOT NULL DEFAULT 0, processed TEXT NOT NULL DEFAULT 'pending',
  edited_at TEXT, revoked_at TEXT, UNIQUE (source_jid, message_id));
CREATE TABLE IF NOT EXISTS opportunities (
  id INTEGER PRIMARY KEY AUTOINCREMENT, message_ref INTEGER NOT NULL, state TEXT NOT NULL, category TEXT NOT NULL,
  title TEXT NOT NULL, organization TEXT, deadline TEXT, deadline_text TEXT, ages TEXT, countries TEXT NOT NULL DEFAULT '[]',
  eligibility TEXT, funding TEXT, funding_type TEXT, fees TEXT, links TEXT NOT NULL DEFAULT '[]', summary TEXT,
  language TEXT NOT NULL, confidence REAL NOT NULL, method TEXT NOT NULL, verification TEXT NOT NULL DEFAULT 'unverified',
  norm_text TEXT NOT NULL, scheduled_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS attributions (opportunity_id INTEGER NOT NULL, message_ref INTEGER NOT NULL, match TEXT NOT NULL,
  PRIMARY KEY (opportunity_id, message_ref));
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, opportunity_id INTEGER NOT NULL, ts TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS destinations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER NOT NULL, jid TEXT NOT NULL, type TEXT NOT NULL, name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT 'ar', enabled INTEGER NOT NULL DEFAULT 1,
  consent INTEGER NOT NULL DEFAULT 0, consent_note TEXT, opted_out INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  UNIQUE (account_id, jid));
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, opportunity_id INTEGER NOT NULL, destination_id INTEGER NOT NULL, destination_jid TEXT NOT NULL,
  account_id INTEGER NOT NULL, body TEXT NOT NULL, image_path TEXT, scheduled_at TEXT NOT NULL, status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, wa_message_id TEXT, error TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, sent_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_once ON jobs (opportunity_id, destination_jid) WHERE status <> 'cancelled';
CREATE TABLE IF NOT EXISTS rules (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  conditions TEXT NOT NULL, actions TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS duplicate_suggestions (opportunity_id INTEGER NOT NULL, other_id INTEGER NOT NULL, method TEXT NOT NULL,
  reason TEXT, status TEXT NOT NULL DEFAULT 'open', PRIMARY KEY (opportunity_id, other_id));
CREATE INDEX IF NOT EXISTS messages_source ON messages (source_id);
CREATE INDEX IF NOT EXISTS opportunities_message ON opportunities (message_ref);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs (status, scheduled_at);
CREATE INDEX IF NOT EXISTS audit_action ON audit (action, ts);
CREATE TABLE IF NOT EXISTS ai_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, opportunity_id INTEGER NOT NULL, status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, run_after TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE IF NOT EXISTS drafts (opportunity_id INTEGER PRIMARY KEY, body TEXT NOT NULL, warnings TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents (opportunity_id INTEGER PRIMARY KEY, status TEXT NOT NULL, pages INTEGER, path TEXT, report TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS posters (opportunity_id INTEGER PRIMARY KEY, path TEXT NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS web_sources (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL, listing_url TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL, frequency_minutes INTEGER NOT NULL, max_pages INTEGER NOT NULL, categories TEXT NOT NULL DEFAULT '', countries TEXT NOT NULL DEFAULT '',
  languages TEXT NOT NULL DEFAULT '', keywords TEXT NOT NULL DEFAULT '', excluded TEXT NOT NULL DEFAULT '', discover_new INTEGER NOT NULL DEFAULT 1,
  monitor_updates INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1, last_run TEXT, next_run TEXT, last_method TEXT, last_error TEXT,
  failures INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS web_items (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL, url TEXT NOT NULL, title TEXT, hash TEXT NOT NULL,
  status TEXT NOT NULL, message_ref INTEGER, deadline TEXT, first_seen TEXT NOT NULL, checked_at TEXT NOT NULL, UNIQUE (source_id, url));
CREATE TABLE IF NOT EXISTS web_logs (id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL, ts TEXT NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, n INTEGER NOT NULL);
`;

export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const now = (): string => new Date().toISOString();

export class Db {
  readonly raw: DatabaseSync;

  constructor(readonly file: string) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.raw = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.raw.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;");
    this.raw.exec(SCHEMA);
    // columns added after a table first shipped
    if (!this.all("PRAGMA table_info(web_items)").some((c) => c.name === "link_status")) this.raw.exec("ALTER TABLE web_items ADD COLUMN link_status TEXT");
  }

  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...args) as T[];
  }

  get<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...args) as T | undefined;
  }

  run(sql: string, ...args: SQLInputValue[]): { changes: number; id: number } {
    const result = this.raw.prepare(sql).run(...args);
    return { changes: Number(result.changes), id: Number(result.lastInsertRowid) };
  }

  tx<T>(fn: () => T): T {
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.raw.exec("COMMIT");
      return out;
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    }
  }

  audit(actor: string, action: string, detail = ""): void {
    this.run("INSERT INTO audit (ts, actor, action, detail) VALUES (?,?,?,?)", now(), actor, action, detail.slice(0, 500));
  }

  count(name: string): void {
    this.run("INSERT INTO counters VALUES (?,1) ON CONFLICT(name) DO UPDATE SET n=n+1", name);
  }

  setting<T>(key: string, fallback: T): T {
    const row = this.get<{ value: string }>("SELECT value FROM settings WHERE key=?", key);
    return row ? (JSON.parse(row.value) as T) : fallback;
  }

  setSetting(key: string, value: unknown): void {
    this.run("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, JSON.stringify(value));
  }

  /** Consistent copy while running; keeps the newest `keep`. */
  backup(dir: string, keep = 7): string {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `platform-${now().replace(/[:.]/g, "-")}.db`);
    this.raw.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    chmodSync(file, 0o600);
    const old = readdirSync(dir).filter((f) => f.startsWith("platform-")).sort().slice(0, -keep);
    old.forEach((f) => rmSync(path.join(dir, f), { force: true }));
    return file;
  }

  close(): void {
    this.raw.close();
  }
}
