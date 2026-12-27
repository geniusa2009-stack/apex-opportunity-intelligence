/** Guide workflow with a stand-in for APEX ONE; the real engine is exercised separately. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createApp } from "../src/app.js";
import { guideRequest, type GuideResult } from "../src/documents.js";
import { createLogger } from "../src/logger.js";

test("the guide request carries only the post's facts, without emoji", () => {
  const r = guideRequest({ id: 1, title: "منحة 🎓 *Sample*", category: "scholarship", deadline: "2027-03-05", links: ["https://example.org/a"], originalText: "🎓 سطر\nDeadline: 2027-03-05\nhttps://example.org/a" });
  assert.equal(r.facts.title, "منحة  Sample");
  assert.deepEqual(r.facts.details, ["سطر"]);
  assert.deepEqual(r.mustAppear, ["2027-03-05", "https://example.org/a"]);
});

test("a guide with a critical finding cannot be approved; a clean one can", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "apex-doc-"));
  let findings: GuideResult["findings"] = [{ severity: "critical", check: "editorial.page_integrity", page: "page-03", message: "content outside the page body" }];
  const app = createApp({
    home, simulated: true, logger: createLogger("error"),
    fetcher: { get: async () => ({ status: 200, body: "", type: "text/html", url: "", etag: null, lastModified: null }), allowed: async () => true, sitemaps: async () => [] },
    guideRunner: async () => ({ pages: 4, findings, evaluated: ["page_integrity"], missing: [], pdf: "x.pdf" }),
  });
  try {
    const ref = app.db.run("INSERT INTO messages (source_jid, message_id, source_name, source_type, ts, collected_at, via, text, content_hash) VALUES ('web:1','a','t','web',0,'2026-01-01','web',?, 'h')",
      "Sample Scholarship\nApply before 5 March 2030, fully funded.\nhttps://example.org/apply").id;
    await app.opportunities.process(ref);
    const id = app.opportunities.list({ limit: 1 })[0]!.id as number;
    await app.documents.build(id);
    assert.equal(app.documents.get(id)!.status, "ready");
    assert.throws(() => app.documents.approve(id), /fix the errors/);
    findings = [];
    await app.documents.build(id);
    app.documents.approve(id);
    assert.equal(app.documents.get(id)!.status, "approved");
  } finally {
    await app.stop?.();
    rmSync(home, { recursive: true, force: true });
  }
});
