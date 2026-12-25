/** SQLite (node:sqlite, WAL) storage with duplicate prevention and edit history. */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { writeFileAtomic } from "./fsutil.js";
import type { Collected, MediaDescriptor } from "./normalize.js";

export type SaveResult = "inserted" | "edited" | "revoked" | "duplicate";

export interface PendingMedia {
  source_id: string;
  message_id: string;
  descriptor: MediaDescriptor;
  attempts: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS messages (
  source_id TEXT NOT NULL, message_id TEXT NOT NULL,
  source_type TEXT NOT NULL, source_name TEXT NOT NULL,
  original_ts INTEGER NOT NULL, collected_at TEXT NOT NULL, via TEXT NOT NULL,
  text TEXT NOT NULL, urls TEXT NOT NULL, content_hash TEXT NOT NULL,
  edited_at TEXT, revoked_at TEXT,
  media_kind TEXT, media_mime TEXT, media_name TEXT, media_path TEXT,
  media_status TEXT, media_descriptor TEXT, media_attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source_id, message_id)
);
CREATE INDEX IF NOT EXISTS messages_content ON messages (source_id, original_ts, content_hash);
CREATE TABLE IF NOT EXISTS edits (
  source_id TEXT NOT NULL, message_id TEXT NOT NULL, previous_text TEXT NOT NULL, edited_at TEXT NOT NULL
);`;

export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  save(item: Collected, via: "live" | "fetch"): SaveResult {
    const now = new Date().toISOString();
    const id = item.source.id;
    const hash = createHash("sha256")
      .update(JSON.stringify([item.text, item.media?.sha256 ?? null, item.otherMedia]))
      .digest("hex");
    return this.tx(() => {
      const row = this.db
        .prepare("SELECT text, content_hash, revoked_at FROM messages WHERE source_id=? AND message_id=?")
        .get(id, item.messageId) as { text: string; content_hash: string; revoked_at: string | null } | undefined;

      if (item.op === "revoke") {
        if (!row || row.revoked_at) return "duplicate";
        this.db.prepare("UPDATE messages SET revoked_at=? WHERE source_id=? AND message_id=?").run(now, id, item.messageId);
        return "revoked";
      }
      if (row) {
        const changed = item.op === "edit" ? row.text !== item.text : item.source.type === "channel" && row.content_hash !== hash;
        if (!changed) return "duplicate";
        this.db.prepare("INSERT INTO edits VALUES (?,?,?,?)").run(id, item.messageId, row.text, now);
        this.db
          .prepare("UPDATE messages SET text=?, urls=?, content_hash=?, edited_at=? WHERE source_id=? AND message_id=?")
          .run(item.text, JSON.stringify(item.urls), hash, now, id, item.messageId);
        return "edited";
      }
      // channel posts can reach us on two paths that label the id differently
      if (item.source.type === "channel") {
        const same = this.db
          .prepare("SELECT 1 FROM messages WHERE source_id=? AND original_ts=? AND content_hash=?")
          .get(id, item.timestamp, hash);
        if (same) return "duplicate";
      }
      const kind = item.media?.kind ?? item.otherMedia;
      this.db
        .prepare(
          `INSERT INTO messages (source_id, message_id, source_type, source_name, original_ts, collected_at, via,
             text, urls, content_hash, edited_at, media_kind, media_mime, media_name, media_status, media_descriptor)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id, item.messageId, item.source.type, item.source.name, item.timestamp, now, via,
          item.text, JSON.stringify(item.urls), hash, item.op === "edit" ? now : null,
          kind ?? null, item.media?.mimeType ?? null, item.media?.fileName ?? null,
          item.media ? "pending" : kind ? "metadata_only" : null,
          item.media ? JSON.stringify(item.media) : null,
        );
      return "inserted";
    });
  }

  pendingMedia(maxAttempts = 5): PendingMedia[] {
    const rows = this.db
      .prepare("SELECT source_id, message_id, media_descriptor, media_attempts FROM messages WHERE media_status='pending' AND media_attempts < ?")
      .all(maxAttempts) as Array<{ source_id: string; message_id: string; media_descriptor: string; media_attempts: number }>;
    return rows.map((r) => ({
      source_id: r.source_id,
      message_id: r.message_id,
      attempts: r.media_attempts,
      descriptor: JSON.parse(r.media_descriptor) as MediaDescriptor,
    }));
  }

  mediaDone(sourceId: string, messageId: string, status: "stored" | "too_large", file: string | null): void {
    // the decryption key is dropped once it is no longer needed
    this.db
      .prepare("UPDATE messages SET media_status=?, media_path=?, media_descriptor=NULL WHERE source_id=? AND message_id=?")
      .run(status, file, sourceId, messageId);
  }

  mediaFailed(sourceId: string, messageId: string): void {
    this.db.prepare("UPDATE messages SET media_attempts=media_attempts+1 WHERE source_id=? AND message_id=?").run(sourceId, messageId);
  }

  count(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n);
  }

  summary(): Array<{ source_type: string; source_name: string; via: string; n: number; media_stored: number }> {
    return this.db
      .prepare(
        "SELECT source_type, source_name, via, COUNT(*) AS n, SUM(media_status='stored') AS media_stored FROM messages GROUP BY source_type, source_name, via",
      )
      .all() as Array<{ source_type: string; source_name: string; via: string; n: number; media_stored: number }>;
  }

  records(): Array<Record<string, unknown>> {
    const rows = this.db.prepare("SELECT * FROM messages ORDER BY original_ts, message_id").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      message_id: r.message_id,
      source_id: r.source_id,
      source_type: r.source_type,
      source_name: r.source_name,
      original_timestamp: new Date(Number(r.original_ts) * 1000).toISOString(),
      collected_at: r.collected_at,
      text: r.text,
      urls: JSON.parse(String(r.urls)) as string[],
      edited_at: r.edited_at,
      revoked_at: r.revoked_at,
      media: r.media_kind
        ? { kind: r.media_kind, mime_type: r.media_mime, file_name: r.media_name, status: r.media_status, path: r.media_path }
        : null,
    }));
  }

  async export(dir: string): Promise<{ json: string; jsonl: string; count: number }> {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const records = this.records();
    const json = path.join(dir, "messages.json");
    const jsonl = path.join(dir, "messages.jsonl");
    await writeFileAtomic(json, JSON.stringify(records, null, 2) + "\n");
    await writeFileAtomic(jsonl, records.map((r) => JSON.stringify(r) + "\n").join(""));
    return { json, jsonl, count: records.length };
  }
}
