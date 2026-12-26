/** Studio and queue against a local stand-in for Workers AI (simulated, not Cloudflare). */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createApp } from "../src/app.js";
import { unsupported } from "../src/creative.js";
import { createLogger } from "../src/logger.js";
import { setSecret, updateSettings } from "../src/settings.js";
import { imageType } from "../src/studio.js";

test("unsupported facts in a draft are flagged", () => {
  assert.deepEqual(unsupported("آخر موعد ٢٨ فبراير 2027 https://a.org/x", "28 February 2027 https://a.org/x"), []);
  assert.deepEqual(unsupported("Apply by 15 March https://evil.example", "28 February 2027"), ["https://evil.example", "15"]);
});

test("free allowance pauses the queue, keeps the job and resumes; poster and draft are used to publish", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "apex-cloud-"));
  let exhausted = true;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const stub = http.createServer((req, res) => {
    if (exhausted) return void res.writeHead(429).end(JSON.stringify({ success: false, errors: [{ message: "daily free allocation of 10,000 neurons used" }] }));
    const result = req.url!.includes("flux") ? { image: png.toString("base64") } : { response: "يا جيكس، فرصة جديدة من APEX مستنياكم. قدموا قبل 28 فبراير 2027 على https://example.org/a" };
    res.end(JSON.stringify({ success: true, result }));
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  process.env.APEX_CF_API = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
  const app = createApp({ home, simulated: true, logger: createLogger("error") });
  try {
    updateSettings(app.db, { cfAccountId: "a".repeat(32) });
    setSecret(app.db, app.vault, "cfToken", "test-token");
    assert.throws(() => updateSettings(app.db, { aiProvider: "anthropic" }), /Zero-cost/);
    const ref = app.db.run(
      "INSERT INTO messages (source_jid, message_id, source_name, source_type, ts, collected_at, via, text, content_hash) VALUES ('x@g.us','1','T','group',1,'t','live',?,'h')",
      "APEX Science Competition for students. Deadline: 28 February 2027. Apply https://example.org/a",
    ).id;
    await app.opportunities.process(ref);
    const id = app.db.get("SELECT id FROM opportunities")!.id as number;

    app.creative.enqueue("write", id);
    app.creative.enqueue("write", id);
    await app.creative.tick();
    assert.equal(app.db.get("SELECT COUNT(*) n FROM ai_jobs")!.n, 1, "not queued twice");
    assert.equal(app.db.get("SELECT status, attempts FROM ai_jobs")!.status, "queued");
    assert.ok(app.creative.pausedUntil(), "paused until the reset");

    exhausted = false;
    await app.creative.tick();
    assert.equal(app.creative.draft(id), null, "nothing runs while paused");
    app.db.setSetting("aiPausedUntil", "");
    await app.creative.tick();
    assert.deepEqual(app.creative.draft(id)!.warnings, []);
    assert.match(app.publisher.preview(id, "ar"), /يا جيكس/);

    app.creative.enqueue("poster", id);
    await app.creative.tick();
    const poster = app.creative.readPoster(id)!;
    assert.equal(imageType(poster), "image/png");
    assert.ok(poster.length > 10_000, "a composed poster, not the raw background");
    await assert.rejects(app.creative.store(id, Buffer.from("<svg/>"), "uploaded"), /PNG or JPEG/);
  } finally {
    delete process.env.APEX_CF_API;
    app.db.close();
    stub.close();
    rmSync(home, { recursive: true, force: true });
  }
});
