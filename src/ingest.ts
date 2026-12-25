/** Allowlisted message -> database, then media, then the opportunity pipeline. */
import { createHash } from "node:crypto";
import { statfsSync } from "node:fs";

import type { Db, Row } from "./db.js";
import { now } from "./db.js";
import type { Logger } from "./logger.js";
import { downloadMedia, TooLargeError } from "./media.js";
import { matchSource, normalizeMessage, textOf, unwrapContent, type Source, type WAMessageLike } from "./normalize.js";

export interface IngestDeps {
  db: Db;
  mediaDir: string;
  logger: Logger;
  maxMediaBytes: () => number;
  /** run the opportunity pipeline for a stored message */
  process: (messageRef: number) => Promise<void>;
  changed: (topic: string) => void;
}

const OPT_OUT = /^\s*(stop|unsubscribe|opt[ -]?out|إيقاف|ايقاف|الغاء|إلغاء|الغاء الاشتراك|إلغاء الاشتراك)\s*[.!]?\s*$/i;

export const language = (text: string): "ar" | "en" | "mixed" => {
  const ar = (text.match(/[\u0621-\u064A]/g) ?? []).length;
  const en = (text.match(/[A-Za-z]/g) ?? []).length;
  if (ar > en * 1.5) return "ar";
  return en > ar * 1.5 ? "en" : "mixed";
};

const list = (value: unknown): string[] =>
  String(value ?? "").split(/[,،\n]/).map((s) => s.trim().toLowerCase()).filter(Boolean);

export function createIngest(deps: IngestDeps) {
  const { db, logger } = deps;
  let chain: Promise<void> = Promise.resolve();

  /** Opt-out replies from consenting contacts are honoured; the text is not stored. */
  const optOut = (accountId: number, message: WAMessageLike): void => {
    if (message.key?.fromMe || !OPT_OUT.test(textOf(unwrapContent(message.message)).text)) return;
    const contacts = db.all("SELECT * FROM destinations WHERE account_id=? AND type='contact'", accountId);
    const match = matchSource(message.key, contacts.map((d) => ({ type: "dm" as const, id: String(d.jid).split("@")[0]!, name: String(d.id) })));
    if (!match) return;
    db.run("UPDATE destinations SET opted_out=1 WHERE id=?", Number(match.name));
    db.run("UPDATE jobs SET status='cancelled', error='recipient opted out' WHERE destination_id=? AND status IN ('queued','paused')", Number(match.name));
    db.audit("system", "destination.opted_out", `destination ${match.name}`);
    deps.changed("publishing");
  };

  async function drain(): Promise<void> {
    for (const row of db.all("SELECT * FROM messages WHERE media_status='pending' AND attempts < 5")) {
      const disk = statfsSync(deps.mediaDir);
      if (disk.bavail * disk.bsize < 1024 ** 3) {
        logger.warn("low_disk_media_paused");
        break;
      }
      try {
        const file = await downloadMedia(JSON.parse(String(row.media_descriptor)), deps.mediaDir, deps.maxMediaBytes());
        db.run("UPDATE messages SET media_status='stored', media_path=?, media_descriptor=NULL WHERE id=?", file, row.id);
      } catch (error) {
        if (error instanceof TooLargeError) db.run("UPDATE messages SET media_status='too_large', media_descriptor=NULL WHERE id=?", row.id);
        else db.run("UPDATE messages SET attempts=attempts+1 WHERE id=?", row.id);
        logger.warn("media_not_stored", { error });
      }
    }
    for (const row of db.all("SELECT id FROM messages WHERE processed='pending' ORDER BY ts")) {
      try {
        await deps.process(row.id as number);
      } catch (error) {
        db.run("UPDATE messages SET processed='error' WHERE id=?", row.id);
        logger.error("processing_failed", { error });
      }
    }
    deps.changed("opportunities");
  }

  const kick = (): Promise<void> => (chain = chain.then(drain).catch((error: unknown) => logger.error("ingest_queue", { error })));

  function handle(accountId: number, message: WAMessageLike, via: "live" | "fetch"): "stored" | "duplicate" | "edited" | "ignored" {
    optOut(accountId, message);
    const account = db.get("SELECT role FROM accounts WHERE id=?", accountId);
    if (!account || account.role === "publish") return "ignored";
    const rows = db.all("SELECT * FROM sources WHERE enabled=1 AND account_id=?", accountId);
    const sources = rows.map((r) => ({
      type: r.type as Source["type"],
      id: r.type === "dm" ? String(r.jid).split("@")[0]! : String(r.jid),
      name: String(r.id),
    }));
    const result = normalizeMessage(message, sources);
    if (!result.ok) return "ignored";
    const item = result.value;
    const source = rows.find((r) => String(r.id) === item.source.name) as Row;
    const jid = String(source.jid);
    const hash = createHash("sha256").update(JSON.stringify([item.text, item.media?.sha256 ?? null])).digest("hex");
    const existing = db.get("SELECT * FROM messages WHERE source_jid=? AND message_id=?", jid, item.messageId);

    if (item.op === "revoke") {
      if (!existing) return "ignored";
      db.run("UPDATE messages SET revoked_at=? WHERE id=?", now(), existing.id);
      return "edited";
    }
    if (existing) {
      // an imported record has no media checksum, so only its text can be compared
      const imported = existing.via === "import" && !existing.account_id;
      const changed = item.op === "edit" || imported ? existing.text !== item.text : source.type === "channel" && existing.content_hash !== hash;
      if (imported && !changed) db.run("UPDATE messages SET account_id=?, content_hash=? WHERE id=?", accountId, hash, existing.id);
      if (!changed) {
        db.count("duplicate_messages");
        return "duplicate";
      }
      db.run("UPDATE messages SET text=?, content_hash=?, edited_at=? WHERE id=?", item.text, hash, now(), existing.id);
      db.audit("system", "message.edited", `message ${existing.id}; review the linked opportunity`);
      db.run("UPDATE opportunities SET state='needs_verification', verification='unverified' WHERE message_ref=? AND state NOT IN ('published','rejected','archived')", existing.id);
      deps.changed("opportunities");
      return "edited";
    }
    if (source.type === "channel" && db.get("SELECT 1 FROM messages WHERE source_jid=? AND ts=? AND content_hash=?", jid, item.timestamp, hash)) {
      db.count("duplicate_messages");
      return "duplicate";
    }
    const keywords = list(source.keywords);
    const languages = list(source.languages);
    if (keywords.length && !keywords.some((k) => item.text.toLowerCase().includes(k))) return "ignored";
    if (languages.length && item.text && !languages.includes(language(item.text)) && language(item.text) !== "mixed") return "ignored";
    db.run(
      `INSERT INTO messages (source_jid, message_id, source_id, account_id, source_name, source_type, ts, collected_at, via,
         text, content_hash, media_kind, media_mime, media_name, media_status, media_descriptor)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      jid, item.messageId, source.id, accountId, source.name, source.type, item.timestamp, now(), via, item.text, hash,
      item.media?.kind ?? item.otherMedia, item.media?.mimeType ?? null, item.media?.fileName ?? null,
      item.media ? "pending" : item.otherMedia ? "metadata_only" : null, item.media ? JSON.stringify(item.media) : null,
    );
    db.run("UPDATE sources SET last_at=?, last_error=NULL, retries=0 WHERE id=?", now(), source.id);
    db.run("UPDATE accounts SET last_activity=? WHERE id=?", now(), accountId);
    deps.changed("messages");
    void kick();
    return "stored";
  }

  return { handle, kick, idle: () => chain };
}
