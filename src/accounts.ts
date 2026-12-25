/** Account lifecycle: pairing, isolation, roles, replacement with rollback. */
import { randomBytes } from "node:crypto";

import QRCode from "qrcode";

import type { Db, Row } from "./db.js";
import { now } from "./db.js";
import type { Logger } from "./logger.js";
import type { WAMessageLike } from "./normalize.js";
import type { Provider, ProviderOptions } from "./provider.js";
import type { Vault } from "./secrets.js";

export type Role = "collect" | "publish" | "both";
export const ROLES: readonly Role[] = ["collect", "publish", "both"];

export interface AccountHooks {
  message(accountId: number, message: WAMessageLike, via: "live" | "fetch"): void;
  opened(accountId: number): void;
  changed(topic: string): void;
}

interface Live {
  provider: Provider;
  ns: string;
  qr?: string | undefined;
  timers: NodeJS.Timeout[];
}

export class Accounts {
  private readonly live = new Map<number, Live>();
  /** replacement pairings, keyed by account id; the old session stays until success */
  private readonly staging = new Map<number, Live>();

  constructor(
    private readonly db: Db,
    private readonly vault: Vault,
    private readonly factory: (options: ProviderOptions) => Provider,
    private readonly logger: Logger,
    private readonly hooks: AccountHooks,
  ) {}

  list(): Row[] {
    return this.db.all("SELECT * FROM accounts ORDER BY id").map((a) => ({
      id: a.id, label: a.label, role: a.role, primary: Boolean(a.is_primary), phone: a.phone, name: a.name,
      enabled: Boolean(a.enabled), state: a.state, detail: a.detail, lastActivity: a.last_activity, createdAt: a.created_at,
      qr: this.staging.get(a.id)?.qr ?? this.live.get(a.id)?.qr ?? null,
      replacing: this.staging.has(a.id),
    }));
  }

  row(id: number): Row {
    const row = this.db.get("SELECT * FROM accounts WHERE id=?", id);
    if (!row) throw new Error("account not found");
    return row;
  }

  provider(id: number): Provider {
    const entry = this.live.get(id);
    if (!entry || this.row(id).state !== "connected") throw new Error("account is not connected");
    return entry.provider;
  }

  canPublish(id: number): boolean {
    const row = this.db.get("SELECT role, enabled FROM accounts WHERE id=?", id);
    return Boolean(row?.enabled) && row?.role !== "collect";
  }

  async add(label: string, role: Role): Promise<number> {
    if (!ROLES.includes(role)) throw new Error("invalid role");
    for (const [id] of this.live) {
      if (!this.row(id).phone) throw new Error("another account is waiting to be paired; scan its code or remove it first");
    }
    const first = !this.db.get("SELECT 1 FROM accounts");
    const { id } = this.db.run(
      "INSERT INTO accounts (label, role, is_primary, auth_ns, state, created_at) VALUES (?,?,?,?,?,?)",
      label.slice(0, 60) || "WhatsApp", role, first ? 1 : 0, randomBytes(8).toString("hex"), "disconnected", now(),
    );
    await this.connect(id);
    return id;
  }

  private state(id: number, state: string, detail: string | null = null): void {
    this.db.run("UPDATE accounts SET state=?, detail=?, last_activity=? WHERE id=?", state, detail, now(), id);
    this.db.run("INSERT INTO connection_events (ts, account_id, event, detail) VALUES (?,?,?,?)", now(), id, state, detail);
    this.hooks.changed("accounts");
  }

  private build(id: number, ns: string, staging: boolean): Live {
    const entry: Live = { provider: undefined as unknown as Provider, ns, timers: [] };
    const map = staging ? this.staging : this.live;
    const current = () => map.get(id) === entry || this.live.get(id) === entry;
    entry.provider = this.factory({
      namespace: ns,
      db: this.db,
      vault: this.vault,
      canSend: () => this.live.get(id) === entry && this.canPublish(id),
      events: {
        qr: (code) => {
          if (!current()) return;
          void QRCode.toString(code, { type: "svg", margin: 1 }).then((svg) => {
            entry.qr = svg;
            if (!staging) this.state(id, "awaiting_qr");
            else this.hooks.changed("accounts");
          });
        },
        open: ({ phone, name }) => {
          if (!current()) return;
          entry.qr = undefined;
          const other = this.db.get("SELECT label FROM accounts WHERE phone=? AND id<>?", phone, id);
          if (other) {
            // the same number twice would mix two accounts' data
            this.discard(id, entry, staging);
            if (!staging) this.state(id, "error", `number already linked as "${other.label}"`);
            return this.db.audit("system", "account.duplicate_number", `account ${id}`);
          }
          if (this.staging.get(id) === entry) this.promote(id, entry);
          this.db.run("UPDATE accounts SET phone=?, name=? WHERE id=?", phone, name, id);
          this.state(id, "connected");
          this.hooks.opened(id);
        },
        close: (code, fatal) => {
          // nobody scanned the code: stop instead of requesting new codes forever
          if (code === 408 && this.staging.get(id) === entry) return this.discard(id, entry, true);
          if (this.live.get(id) !== entry) return;
          if (code === 408 && !this.row(id).phone) {
            this.discard(id, entry, false);
            return this.state(id, "disconnected", "QR code expired; press Reconnect for a new one");
          }
          this.clearTimers(entry);
          this.logger.warn("account_disconnected", { account: id, code });
          this.state(id, fatal ? "error" : "reconnecting", fatal ?? `code ${code ?? "unknown"}`);
        },
        message: (message, via) => {
          if (this.live.get(id) === entry) this.hooks.message(id, message, via);
        },
        contacts: (list) => {
          if (this.live.get(id) !== entry) return;
          for (const c of list) {
            if (!/@(s\.whatsapp\.net|g\.us|lid|newsletter)$/.test(c.jid)) continue;
            this.db.run(
              "INSERT INTO contacts VALUES (?,?,?) ON CONFLICT(account_id,jid) DO UPDATE SET name=COALESCE(NULLIF(excluded.name,''), contacts.name)",
              id, c.jid, c.name,
            );
          }
        },
      },
    });
    return entry;
  }

  private clearTimers(entry: Live): void {
    entry.timers.forEach(clearTimeout);
    entry.timers = [];
  }

  /** Timers that die with the current connection. */
  schedule(id: number, ms: number, task: () => void): void {
    this.live.get(id)?.timers.push(setTimeout(task, ms).unref());
  }

  private discard(id: number, entry: Live, staging: boolean): void {
    this.clearTimers(entry);
    entry.provider.stop();
    (staging ? this.staging : this.live).delete(id);
    if (staging) this.db.run("DELETE FROM auth_state WHERE ns=?", entry.ns);
    this.hooks.changed("accounts");
  }

  private promote(id: number, entry: Live): void {
    const old = this.live.get(id);
    const oldNs = this.row(id).auth_ns as string;
    if (old) {
      this.clearTimers(old);
      old.provider.stop();
    }
    this.db.tx(() => {
      this.db.run("UPDATE accounts SET auth_ns=? WHERE id=?", entry.ns, id);
      this.db.run("DELETE FROM auth_state WHERE ns=?", oldNs);
    });
    this.staging.delete(id);
    this.live.set(id, entry);
    this.db.audit("admin", "account.replaced", `account ${id}`);
  }

  async connect(id: number): Promise<void> {
    const account = this.row(id);
    this.disconnect(id, false);
    this.db.run("UPDATE accounts SET enabled=1 WHERE id=?", id);
    const entry = this.build(id, account.auth_ns as string, false);
    this.live.set(id, entry);
    this.state(id, "connecting");
    await entry.provider.start();
  }

  disconnect(id: number, record = true): void {
    const entry = this.live.get(id);
    if (entry) this.discard(id, entry, false);
    if (record) {
      this.db.run("UPDATE accounts SET enabled=0 WHERE id=?", id);
      this.state(id, "disconnected");
    }
  }

  /** Pair a new number for this account; the current one keeps working until then. */
  async replace(id: number): Promise<void> {
    this.row(id);
    this.cancelReplace(id);
    const entry = this.build(id, randomBytes(8).toString("hex"), true);
    this.staging.set(id, entry);
    await entry.provider.start();
  }

  cancelReplace(id: number): void {
    const entry = this.staging.get(id);
    if (entry) this.discard(id, entry, true);
  }

  update(id: number, patch: { label?: string; role?: Role; primary?: boolean }): void {
    this.row(id);
    if (patch.label !== undefined) this.db.run("UPDATE accounts SET label=? WHERE id=?", patch.label.slice(0, 60), id);
    if (patch.role !== undefined) {
      if (!ROLES.includes(patch.role)) throw new Error("invalid role");
      this.db.run("UPDATE accounts SET role=? WHERE id=?", patch.role, id);
    }
    if (patch.primary) this.db.run("UPDATE accounts SET is_primary=(id=?)", id);
    this.hooks.changed("accounts");
  }

  /** Unlinks the device; collected messages and opportunities stay. */
  async remove(id: number): Promise<void> {
    const account = this.row(id);
    this.cancelReplace(id);
    const entry = this.live.get(id);
    if (entry) {
      await entry.provider.logout();
      this.discard(id, entry, false);
    }
    this.db.tx(() => {
      this.db.run("DELETE FROM auth_state WHERE ns=?", account.auth_ns as string);
      this.db.run("DELETE FROM contacts WHERE account_id=?", id);
      this.db.run("UPDATE sources SET enabled=0, last_error='account removed; assign another account' WHERE account_id=?", id);
      this.db.run("UPDATE destinations SET enabled=0 WHERE account_id=?", id);
      this.db.run("UPDATE jobs SET status='cancelled', error='account removed' WHERE account_id=? AND status IN ('queued','paused')", id);
      this.db.run("DELETE FROM accounts WHERE id=?", id);
      if (account.is_primary) {
        this.db.run("UPDATE accounts SET is_primary=1 WHERE id=(SELECT id FROM accounts ORDER BY phone IS NULL, id LIMIT 1)");
      }
    });
    this.hooks.changed("accounts");
  }

  async startAll(): Promise<void> {
    for (const a of this.db.all("SELECT id FROM accounts WHERE enabled=1 AND phone IS NOT NULL")) {
      await this.connect(a.id as number).catch((error: unknown) => this.logger.error("account_start_failed", { error }));
    }
  }

  stopAll(): void {
    for (const map of [this.live, this.staging]) {
      for (const entry of map.values()) {
        this.clearTimers(entry);
        entry.provider.stop();
      }
      map.clear();
    }
    this.db.run("UPDATE accounts SET state='disconnected'");
  }
}
