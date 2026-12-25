import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { postsFromReply } from "../src/channels.js";
import { createCollector } from "../src/collector.js";
import type { Config } from "../src/config.js";
import { FATAL, reconnectDelayMs } from "../src/connection.js";
import { createLogger } from "../src/logger.js";
import { downloadMedia, readLimited, TooLargeError } from "../src/media.js";
import { matchSource, normalizeMessage, type WAMessageLike } from "../src/normalize.js";
import { acquireLock } from "../src/runtime.js";
import { Store } from "../src/store.js";

const config: Config = {
  sources: [
    { type: "group", id: "111@g.us", name: "فرص" },
    { type: "channel", id: "222@newsletter", name: "APEX" },
    { type: "dm", id: "201000000000", name: "approved" },
  ],
  maxMediaBytes: 1024,
  channelPollMinutes: 5,
};
const tmp = () => mkdtempSync(path.join(os.tmpdir(), "apex-test-"));
const msg = (remoteJid: string, id: string, text: string, extra: Partial<NonNullable<WAMessageLike["key"]>> = {}): WAMessageLike => ({
  key: { remoteJid, id, fromMe: false, ...extra },
  message: { conversation: text },
  messageTimestamp: 1_760_000_000,
});
const setup = () => {
  const dir = tmp();
  const store = new Store(path.join(dir, "c.db"));
  return { dir, store, collector: createCollector(config, store, path.join(dir, "media"), createLogger("error", () => {})) };
};
const TEXT = "منحة دراسية 🎓  Apply now:\nhttps://example.org/apply?x=1.\n\n*الموعد* 30/1";

describe("filtering", () => {
  it("accepts only allowlisted sources", () => {
    const { store, collector } = setup();
    for (const jid of ["999@g.us", "888@newsletter", "201111111111@s.whatsapp.net", "status@broadcast", "55@lid"]) collector.handle(msg(jid, jid, "x"));
    assert.equal(store.count(), 0);
    assert.equal(collector.counters.ignored, 5);
  });
  it("drops own group/dm messages but keeps own channel posts", () => {
    assert.equal(normalizeMessage(msg("111@g.us", "a", "x", { fromMe: true }), config.sources).ok, false);
    assert.equal(normalizeMessage(msg("222@newsletter", "a", "x", { fromMe: true }), config.sources).ok, true);
  });
  it("matches a LID-addressed direct chat by its phone number", () => {
    assert.equal(matchSource({ remoteJid: "55@lid", remoteJidAlt: "201000000000@s.whatsapp.net" }, config.sources)?.type, "dm");
  });
});

describe("storage", () => {
  it("preserves text exactly, extracts URLs, deduplicates and survives reopen", async () => {
    const { dir, store, collector } = setup();
    collector.handle(msg("111@g.us", "m1", TEXT));
    collector.handle(msg("111@g.us", "m1", TEXT));
    assert.equal(collector.counters.duplicate, 1);
    store.close();
    const again = new Store(path.join(dir, "c.db"));
    const [record] = again.records();
    assert.equal(record!.text, TEXT);
    assert.deepEqual(record!.urls, ["https://example.org/apply?x=1"]);
    assert.equal(record!.original_timestamp, "2025-10-09T08:53:20.000Z");
    const out = await again.export(path.join(dir, "x"));
    assert.equal(out.count, 1);
    assert.equal(JSON.parse(readFileSync(out.jsonl, "utf8").trim()).text, TEXT);
  });
  it("records edits and deletions", () => {
    const { store, collector } = setup();
    collector.handle(msg("111@g.us", "m1", "old"));
    const protocol = (type: number, extra: object) => ({ ...msg("111@g.us", "p", ""), message: { protocolMessage: { type, key: { id: "m1" }, ...extra } } });
    collector.handle(protocol(14, { editedMessage: { conversation: "new" } }));
    collector.handle(protocol(0, {}));
    const [record] = store.records();
    assert.equal(record!.text, "new");
    assert.ok(record!.edited_at && record!.revoked_at);
  });
  it("deduplicates a channel post seen live and by fetch, and notices a channel edit", () => {
    const { store, collector } = setup();
    collector.handle(msg("222@newsletter", "LIVE", "post", { server_id: "7" }));
    collector.handle(msg("222@newsletter", "7", "post"), "fetch");
    collector.handle(msg("222@newsletter", "other-id", "post"), "fetch");
    assert.equal(store.count(), 1);
    collector.handle(msg("222@newsletter", "7", "post (edited)"), "fetch");
    assert.equal(collector.counters.edited, 1);
  });
  it("stays intact when the process is killed while writing", async () => {
    const dir = tmp();
    const db = path.join(dir, "c.db");
    const store = new URL("../src/store.js", import.meta.url).href;
    const code = `import {Store} from ${JSON.stringify(store)};
      const s = new Store(${JSON.stringify(db)});
      for (let i = 0; ; i++) { s.save({op:"new",source:{type:"group",id:"111@g.us",name:"g"},messageId:"m"+i,timestamp:1,text:"t".repeat(500),urls:[],media:null,otherMedia:null},"live"); if (i === 50) console.log("go"); }`;
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((resolve) => child.stdout.once("data", resolve));
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    const check = new DatabaseSync(db);
    assert.equal((check.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
    assert.ok(new Store(db).count() > 50);
  });
});

describe("media", () => {
  const descriptor = { kind: "image" as const, mimeType: "image/jpeg", fileName: null, sha256: null, mediaKey: null, directPath: "/x", url: null };
  it("enforces the size limit", async () => {
    await assert.rejects(downloadMedia({ ...descriptor, size: 5000 }, tmp(), 1024), TooLargeError);
    await assert.rejects(readLimited((async function* () { yield Buffer.alloc(800); yield Buffer.alloc(800); })(), 1024), TooLargeError);
  });
  it("downloads channel media from WhatsApp hosts only and stores it atomically", async (t) => {
    await assert.rejects(downloadMedia({ ...descriptor, size: 3, directPath: null, url: "https://evil.example/x" }, tmp(), 1024), /untrusted/);
    t.mock.method(globalThis, "fetch", async () => new Response("abc"));
    const dir = tmp();
    const file = await downloadMedia({ ...descriptor, size: 3 }, dir, 1024);
    assert.equal(readFileSync(file, "utf8"), "abc");
    assert.equal(readdirSync(dir).length, 1);
  });
  it("keeps a failed download pending for retry after restart", () => {
    const { store } = setup();
    store.save({ op: "new", source: config.sources[0]!, messageId: "i", timestamp: 1, text: "cap", urls: [], media: { ...descriptor, size: 3 }, otherMedia: null }, "live");
    store.mediaFailed("111@g.us", "i");
    assert.equal(store.pendingMedia()[0]?.attempts, 1);
  });
});

describe("connection and runtime", () => {
  it("parses fetched channel posts", () => {
    const reply = { tag: "iq", attrs: {}, content: [{ tag: "message_updates", attrs: {}, content: [{ tag: "messages", attrs: {}, content: [{ tag: "message", attrs: { server_id: "9", t: "5" }, content: [{ tag: "plaintext", attrs: {}, content: Buffer.from("hi") }] }] }] }] };
    const [post] = postsFromReply(reply, "222@newsletter", (b) => ({ conversation: b.toString() }));
    assert.equal(post?.key?.server_id, "9");
    assert.deepEqual(post?.message, { conversation: "hi" });
  });
  it("backs off exponentially with a ceiling and never retries restrictions", () => {
    assert.equal(reconnectDelayMs(0, () => 1), 1000);
    assert.equal(reconnectDelayMs(3, () => 1), 8000);
    assert.equal(reconnectDelayMs(50, () => 1), 60000);
    for (const code of [401, 403, 440]) assert.ok(FATAL[code]);
  });
  it("allows one running instance", async () => {
    const lock = path.join(tmp(), "pid");
    const other = spawn("sleep", ["5"]);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(lock, String(other.pid));
    assert.throws(() => acquireLock(lock), /already running/);
    other.kill();
  });
});
