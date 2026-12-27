/** Official-source evidence, the publication gate for website content and the weekly report. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { weeklyRequest } from "../src/documents.js";
import { dateForms, linkKind, officialCheck } from "../src/verify.js";
import type { Fetcher } from "../src/web/fetch.js";

const fetcher = (status: number, body = ""): Fetcher => ({
  get: async (url) => ({ status, url, type: "text/html", body, etag: null, lastModified: null }),
  allowed: async () => true,
  sitemaps: async () => [],
});

test("a refusal is not a broken link; only 404 and 410 are", () => {
  assert.deepEqual([200, 404, 410, 401, 403, 429, 503].map(linkKind), ["ok", "broken", "broken", "restricted", "restricted", "restricted", "temporary"]);
});

test("the official page is read for the deadline and the title, and never trusted by itself", async () => {
  const o = { title: "Gates Cambridge Scholarship 2027", deadline: "2027-03-05", links: ["https://provider.example.org/apply"] };
  assert.ok(dateForms("2027-03-05").includes("5 march 2027"));
  const good = await officialCheck(fetcher(200, "<html><head><title>Gates Cambridge</title></head><body><p>The scholarship closes on March 5, 2027.</p></body></html>"), o);
  assert.deepEqual([good.kind, good.deadlineOnPage, good.titleWords], ["ok", true, { found: 3, of: 3 }]);
  const other = await officialCheck(fetcher(200, "<html><body><p>Closes 1 April 2027</p></body></html>"), o);
  assert.equal(other.deadlineOnPage, false);
  const refused = await officialCheck(fetcher(403), o);
  assert.deepEqual([refused.kind, refused.deadlineOnPage], ["restricted", null]);
  const down: Fetcher = { ...fetcher(200), get: async () => Promise.reject(new Error("timeout")) };
  assert.equal((await officialCheck(down, o)).kind, "unchecked");
});

test("the weekly report takes only verified, approved, still-open opportunities", () => {
  const base = { organization: "Org", links: [], state: "approved", verification: "verified" };
  const list = [
    { ...base, title: "open", deadline: "2027-01-20" },
    { ...base, title: "unverified", deadline: "2027-01-10", verification: "unverified" },
    { ...base, title: "not approved", deadline: "2027-01-10", state: "needs_verification" },
    { ...base, title: "closed", deadline: "2026-12-01" },
    { ...base, title: "far", deadline: "2027-06-01" },
  ];
  assert.deepEqual(weeklyRequest(list, "2026-12-27").facts.items.map((i: { title: string }) => i.title), ["open"]);
  assert.throws(() => weeklyRequest(list.slice(1), "2026-12-27"), /nothing to report/);
});

test("what a website said cannot be published until a person verifies it", async () => {
  const { createApp } = await import("../src/app.js");
  const { createLogger } = await import("../src/logger.js");
  const home = mkdtempSync(path.join(os.tmpdir(), "apex-verify-"));
  const app = createApp({ home, simulated: true, logger: createLogger("error", () => {}), guideRunner: null, fetcher: fetcher(404) });
  try {
    app.db.run(
      "INSERT INTO messages (source_jid, message_id, source_name, source_type, ts, collected_at, via, text, content_hash) VALUES ('web:1','1','Site','web',1,?, 'web', ?, 'h')",
      new Date().toISOString(), "Full Scholarship 2027\nApply before the deadline: 15 March 2027\nhttps://example.org/apply",
    );
    app.ingest.kick();
    await new Promise((r) => setTimeout(r, 200));
    const id = app.opportunities.list({})[0]!.id;
    app.opportunities.setState(id, "approved");
    const publish = () => app.publisher.enqueue({ opportunityId: id, destinationIds: [], actor: "admin" });
    assert.throws(publish, /verified/);
    app.opportunities.verify(id, true);
    assert.deepEqual(publish(), []);
  } finally {
    app.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
