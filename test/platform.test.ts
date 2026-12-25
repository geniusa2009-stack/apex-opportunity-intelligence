/** Integration tests on the real app, database and HTTP server; WhatsApp is SIMULATED. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import { createApp, importExport, type App } from "../src/app.js";
import { fakes } from "../src/fake.js";
import { createLogger } from "../src/logger.js";
import { authState } from "../src/provider.js";
import { createServer } from "../src/server.js";
import { getSettings } from "../src/settings.js";
import { ARABIC } from "./fixtures.js";

process.env.APEX_KEY_FILE = "1";
process.env.APEX_FAKE_PAIR_MS = "20";
const quiet = createLogger("error", () => {});
const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const home = () => mkdtempSync(path.join(os.tmpdir(), "apex-oi-"));
const open: App[] = [];
const boot = async (dir = home()) => {
  const app = createApp({ home: dir, simulated: true, logger: quiet });
  open.push(app);
  await app.start();
  return app;
};
after(() => open.forEach((a) => a.stop()));

const fakeOf = (app: App, accountId: number) => fakes.get(app.accounts.row(accountId).auth_ns as string)!;
const post = (app: App, accountId: number, jid: string, id: string, text: string) =>
  fakeOf(app, accountId).emit({ key: { remoteJid: jid, id, fromMe: false }, message: { conversation: text }, messageTimestamp: 1_790_000_000 });
const group = (app: App, accountId: number, jid = "120000000001@g.us") =>
  app.db.run("INSERT INTO sources (account_id, jid, type, name, created_at) VALUES (?,?,'group','Source',?)", accountId, jid, "x").id;
const destination = (app: App, accountId: number, jid: string, type = "group", consent = 0) =>
  app.db.run("INSERT INTO destinations (account_id, jid, type, name, consent, created_at) VALUES (?,?,?,?,?,'x')", accountId, jid, type, jid, consent).id;

async function seeded() {
  const app = await boot();
  const account = await app.accounts.add("Main", "both");
  await wait();
  group(app, account);
  post(app, account, "120000000001@g.us", "m1", ARABIC);
  await wait();
  const [opportunity] = app.opportunities.list();
  return { app, account, opportunity: opportunity! };
}
const release = (app: App) => app.db.setSetting("settings", { ...getSettings(app.db), emergencyStop: false, minIntervalSeconds: 0 });

describe("accounts and collection", () => {
  it("pairs by QR, stores session state encrypted and restores it after restart", async () => {
    const dir = home();
    const app = await boot(dir);
    const id = await app.accounts.add("Collector", "collect");
    await wait();
    assert.equal(app.accounts.list()[0]!.state, "connected");
    const auth = await authState(app.db, app.vault, "unit");
    await auth.state.keys.set({ session: { a: { secret: Buffer.from("topsecret") } } });
    const raw = app.db.get("SELECT value FROM auth_state WHERE ns='unit'")!.value as Uint8Array;
    assert.ok(!Buffer.from(raw).toString("latin1").includes("secret"));
    assert.deepEqual(Buffer.from((await auth.state.keys.get("session", ["a"])).a!["secret" as never]), Buffer.from("topsecret"));
    app.stop();
    const again = await boot(dir);
    await wait();
    assert.equal(again.accounts.row(id).state, "connected");
    assert.equal(again.accounts.list()[0]!.qr, null);
  });
  it("collects allowlisted sources only and isolates accounts", async () => {
    const app = await boot();
    const a = await app.accounts.add("A", "collect");
    const b = await app.accounts.add("B", "collect");
    await wait();
    group(app, a);
    post(app, a, "999@g.us", "x", ARABIC);
    post(app, b, "120000000001@g.us", "y", ARABIC);
    post(app, a, "201555555555@s.whatsapp.net", "z", ARABIC);
    await wait();
    assert.equal(app.db.all("SELECT * FROM messages").length, 0);
    post(app, a, "120000000001@g.us", "ok", ARABIC);
    await wait();
    assert.equal(app.db.all("SELECT * FROM messages").length, 1);
  });
  it("applies keyword filters and prevents exact, cross-source and near duplicates", async () => {
    const { app, account } = await seeded();
    post(app, account, "120000000001@g.us", "m1", ARABIC);
    group(app, account, "120000000002@g.us");
    post(app, account, "120000000002@g.us", "m2", ARABIC);
    post(app, account, "120000000002@g.us", "m3", ARABIC + "\nشاركوها مع أصحابكم");
    await wait(250);
    assert.equal(app.opportunities.list().length, 1);
    assert.equal(app.opportunities.list()[0]!.copies, 3);
    app.db.run("UPDATE sources SET keywords='robotics'");
    post(app, account, "120000000001@g.us", "m9", "A long post about something else entirely");
    await wait();
    assert.equal(app.db.all("SELECT * FROM messages").length, 3);
  });
  it("survives a dropped connection and replaces a number with rollback", async () => {
    const app = await boot();
    const id = await app.accounts.add("A", "collect");
    await wait();
    fakeOf(app, id).drop();
    assert.equal(app.accounts.row(id).state, "reconnecting");
    await wait();
    assert.equal(app.accounts.row(id).state, "connected");
    const ns = app.accounts.row(id).auth_ns;
    process.env.APEX_FAKE_PAIR_MS = "5000";
    await app.accounts.replace(id);
    await wait();
    app.accounts.cancelReplace(id);
    assert.equal(app.accounts.row(id).auth_ns, ns, "cancel keeps the old session");
    assert.equal(app.accounts.row(id).state, "connected");
    process.env.APEX_FAKE_PAIR_MS = "20";
    await app.accounts.replace(id);
    await wait(200);
    assert.notEqual(app.accounts.row(id).auth_ns, ns);
    assert.equal(app.db.all("SELECT * FROM auth_state WHERE ns=?", ns).length, 0);
  });
  it("keeps collected data when an account is removed", async () => {
    const { app, account } = await seeded();
    await app.accounts.remove(account);
    assert.equal(app.opportunities.list().length, 1);
    assert.equal(app.db.get("SELECT enabled FROM sources")!.enabled, 0);
  });
});

describe("publishing", () => {
  it("requires approval, an allowlisted consenting destination and a released stop", async () => {
    const { app, account, opportunity } = await seeded();
    const g = destination(app, account, "120000000002@g.us");
    const c = destination(app, account, "201222222222@s.whatsapp.net", "contact", 0);
    const queue = (ids: number[]) => app.publisher.enqueue({ opportunityId: opportunity.id, destinationIds: ids, actor: "admin" });
    assert.throws(() => queue([g]), /approved/);
    app.opportunities.setState(opportunity.id, "approved");
    const results = queue([g, c, 999]);
    assert.ok(results[0]!.jobId);
    assert.match(results[1]!.error!, /consent/);
    assert.match(results[2]!.error!, /allowlist/);
    await app.publisher.tick();
    assert.equal(fakeOf(app, account).sent.length, 0, "emergency stop is on by default");
    release(app);
    await app.publisher.tick();
    await app.publisher.tick();
    assert.equal(fakeOf(app, account).sent.length, 1);
    assert.equal(app.opportunities.get(opportunity.id).state, "published");
    assert.match(queue([g])[0]!.error!, /already/);
  });
  it("never publishes from a collect-only account", async () => {
    const { app, account, opportunity } = await seeded();
    const g = destination(app, account, "120000000002@g.us");
    app.accounts.update(account, { role: "collect" });
    app.opportunities.setState(opportunity.id, "approved");
    assert.match(app.publisher.enqueue({ opportunityId: opportunity.id, destinationIds: [g], actor: "admin" })[0]!.error!, /not allowed/);
  });
  it("honours opt-out, rate limits and safe retries", async () => {
    const { app, account, opportunity } = await seeded();
    const c = destination(app, account, "201222222222@s.whatsapp.net", "contact", 1);
    const g = destination(app, account, "120000000002@g.us");
    const h = destination(app, account, "120000000003@g.us");
    app.opportunities.setState(opportunity.id, "approved");
    app.publisher.enqueue({ opportunityId: opportunity.id, destinationIds: [c, g, h], actor: "admin" });
    post(app, account, "201222222222@s.whatsapp.net", "stop", "إلغاء الاشتراك");
    assert.equal(app.db.get("SELECT status FROM jobs WHERE destination_id=?", c)!.status, "cancelled");
    assert.equal(app.db.all("SELECT * FROM messages").length, 1, "the opt-out text is not stored");
    app.db.setSetting("settings", { ...getSettings(app.db), emergencyStop: false, minIntervalSeconds: 60 });
    fakeOf(app, account).failNextSend = "unknown";
    await app.publisher.tick();
    assert.deepEqual(app.db.all("SELECT status FROM jobs WHERE destination_id<>? ORDER BY id", c).map((j) => j.status), ["unknown", "queued"], "interval holds the second");
    const job = app.db.get("SELECT * FROM jobs WHERE status='unknown'")!;
    assert.throws(() => app.publisher.action(job.id, "retry"), /uncertain/);
    app.publisher.action(job.id, "retry", true);
    release(app);
    await app.publisher.tick();
    assert.equal(fakeOf(app, account).sent.find((s) => s.jid === "120000000002@g.us")!.messageId, job.wa_message_id);
  });
  it("marks a send interrupted by a crash as uncertain instead of resending", async () => {
    const { app, account, opportunity } = await seeded();
    const g = destination(app, account, "120000000002@g.us");
    app.opportunities.setState(opportunity.id, "approved");
    app.publisher.enqueue({ opportunityId: opportunity.id, destinationIds: [g], actor: "admin" });
    app.db.run("UPDATE jobs SET status='sending'");
    app.stop();
    const again = await boot(app.paths.home);
    assert.equal(again.db.get("SELECT status FROM jobs")!.status, "unknown");
  });
  it("dry-runs rules without side effects and keeps automation off unless enabled", async () => {
    const { app, account, opportunity } = await seeded();
    const g = destination(app, account, "120000000002@g.us");
    const actions = { setState: "approved" as const, destinations: [g], autoPublish: true };
    const dry = app.rules.dryRun({ categories: ["scholarship"] }, actions);
    assert.equal(dry.matched, 1);
    assert.equal(dry.wouldPublish, false);
    app.rules.save({ name: "auto", enabled: true, conditions: {}, actions });
    app.rules.apply(opportunity.id);
    assert.equal(app.opportunities.get(opportunity.id).state, "ready_for_review", "manual approval downgrades rule approval");
    assert.equal(app.db.all("SELECT * FROM jobs").length, 0);
    app.db.setSetting("settings", { ...getSettings(app.db), manualApproval: false, autoPublish: true, emergencyStop: false });
    app.rules.apply(opportunity.id);
    assert.equal(app.db.all("SELECT * FROM jobs").length, 1);
  });
});

describe("web security and data", () => {
  it("enforces login, CSRF, host and origin", async () => {
    const app = await boot();
    const port = 41000 + Math.floor(Math.random() * 2000);
    const server = createServer(app, port);
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    const call = (p: string, headers: Record<string, string> = {}, body?: object) =>
      fetch(`http://127.0.0.1:${port}${p}`, body ? { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) } : { headers });
    assert.equal((await call("/api/overview")).status, 401);
    assert.equal((await call("/api/setup", {}, { password: "short" })).status, 400);
    const setup = await call("/api/setup", {}, { password: "test-password-123" });
    const cookie = setup.headers.get("set-cookie")!;
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    const session = cookie.split(";")[0]!;
    const { csrf } = (await setup.json()) as { csrf: string };
    assert.equal((await call("/api/overview", { cookie: session })).status, 200);
    assert.equal((await call("/api/emergency-stop", { cookie: session }, {})).status, 403);
    assert.equal((await call("/api/emergency-stop", { cookie: session, "x-csrf": csrf }, {})).status, 200);
    assert.equal((await call("/api/session", { origin: "http://evil.example" })).status, 403);
    const rebound = await new Promise<number>((r) => http.get({ host: "127.0.0.1", port, path: "/api/session", headers: { host: "evil.example" } }, (res) => r(res.statusCode!)));
    assert.equal(rebound, 421);
    assert.equal((await call("/media/1", { cookie: session })).status, 404);
    for (let i = 0; i < 5; i++) await call("/api/login", {}, { password: "nope" });
    assert.equal((await call("/api/login", {}, { password: "test-password-123" })).status, 429);
    const unknownAccount = await call("/api/sources", { cookie: session, "x-csrf": csrf }, { accountId: 77, type: "group", value: "x" });
    assert.equal(unknownAccount.status, 400);
    server.closeAllConnections();
    server.close();
  });
  it("backs up, and imports a Phase 1 export without duplicating it", async () => {
    const app = await boot();
    const file = path.join(app.paths.home, "messages.json");
    writeFileSync(file, JSON.stringify([{ message_id: "1", source_id: "1@newsletter", source_type: "channel", source_name: "Apex", original_timestamp: "2026-12-20T00:00:00Z", collected_at: "2026-12-25T00:00:00Z", text: ARABIC, media: null }]));
    assert.deepEqual(importExport(app, file), { imported: 1, skipped: 0 });
    assert.deepEqual(importExport(app, file), { imported: 0, skipped: 1 });
    await app.ingest.kick();
    assert.equal(app.opportunities.list().length, 1);
    assert.ok(readFileSync(app.db.backup(app.paths.backups)).length > 1000);
  });
});
