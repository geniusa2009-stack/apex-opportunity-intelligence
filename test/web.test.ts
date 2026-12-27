/** Web discovery against a local site (the private-address guard is off only here). */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createApp } from "../src/app.js";
import { createLogger } from "../src/logger.js";
import { createFetcher, isPublicAddress, robotsRules } from "../src/web/fetch.js";
import { parsePage, parseSitemap, unwrap } from "../src/web/parse.js";

test("structured data gives the expiry and the provider's own page; sitemaps keep their dates", () => {
  const page = parsePage(`<html><head><script type="application/ld+json">{"@graph":[{"@type":"MonetaryGrant","expires":"2027-01-06","sameAs":"https://provider.example.org/apply","funder":{"name":"Trust"}}]}</script></head><body><h1>Scholarship</h1></body></html>`, "https://agg.example.com/s/1");
  assert.deepEqual([page.deadline, page.officialLink, page.organization], ["2027-01-06", "https://provider.example.org/apply", "Trust"]);
  assert.equal(parseSitemap("<urlset><url><loc>https://a.example/x</loc><lastmod>2026-09-18</lastmod></url></urlset>", "https://a.example/").pages[0]!.updated, "2026-09-18");
});

test("redirect wrappers give the real application address", () => {
  assert.equal(unwrap("https://a.example/link?u=https%3A%2F%2Fjobs.example.org%2Fapply%3Fx%3D1"), "https://jobs.example.org/apply?x=1");
  assert.equal(unwrap("https://a.example/page?u=abc"), "https://a.example/page?u=abc");
});

test("private and local addresses are refused, directly and after a redirect", async () => {
  for (const bad of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "169.254.169.254", "172.20.0.1", "100.64.1.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1"]) {
    assert.equal(isPublicAddress(bad), false, bad);
  }
  assert.equal(isPublicAddress("93.184.216.34"), true);
  const fetcher = createFetcher({ delayMs: 0 });
  for (const url of ["http://127.0.0.1/", "http://localhost/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://2130706433/", "file:///etc/passwd", "http://example.org:8080/", "http://user:pw@example.org/"]) {
    await assert.rejects(fetcher.get(url), url);
  }
});

test("robots.txt: the longest rule wins and our own group replaces the general one", () => {
  const rules = robotsRules("User-agent: *\nDisallow: /private\nAllow: /private/open\n");
  assert.equal(rules.allows("/private/x"), false);
  assert.equal(rules.allows("/private/open/a"), true);
  assert.equal(robotsRules("User-agent: apexdiscoverbot\nDisallow: /\n\nUser-agent: *\nDisallow:\n").allows("/a"), false);
});

test("a website is collected once, merged with the same opportunity from WhatsApp, and a change returns it to review", async () => {
  let deadline = "2027-03-05";
  const article = () => `<html><head><title>APEX Science Scholarship 2027</title></head><body><nav><a href="/login">Login</a></nav><article><h1>APEX Science Scholarship 2027</h1>
    <p>A fully funded scholarship for high school students from Egypt who love science and research. Deadline: ${deadline}. Applicants must be between the ages of 16 and 18.</p>
    <p>Read the conditions carefully, prepare your documents and send your application before the closing date. Selected students join a four week programme.</p>
    <a href="https://official.example.org/apply">Apply here</a></article></body></html>`;
  const server = http.createServer((req, res) => {
    const host = `http://${req.headers.host}`;
    if (req.url === "/robots.txt") return void res.end("User-agent: *\nDisallow: /blocked\n");
    if (req.url === "/feed.xml") {
      res.writeHead(200, { "content-type": "application/rss+xml" });
      return void res.end(`<rss><channel><item><title>APEX Science Scholarship 2027</title><link>${host}/s1</link></item><item><title>News</title><link>${host}/news</link></item><item><title>Hidden</title><link>${host}/blocked</link></item></channel></rss>`);
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(req.url === "/news" ? "<article><h1>Our team had a lovely day</h1><p>Photos from the picnic.</p></article>" : article());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const home = mkdtempSync(path.join(os.tmpdir(), "apex-web-"));
  const app = createApp({ home, simulated: true, logger: createLogger("error"), fetcher: createFetcher({ insecure: true, delayMs: 0 }) });
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/feed.xml`;
    const id = app.web.save({ url });
    assert.deepEqual(await app.web.collect(id), { found: 3, added: 1, updated: 0, skipped: 1, failed: 1 });
    await app.ingest.idle();
    assert.equal(app.db.get("SELECT COUNT(*) n FROM opportunities")!.n, 1);
    const o = app.opportunities.list({})[0]!;
    assert.equal(o.deadline, "2027-03-05");
    assert.equal(o.links[0], "https://official.example.org/apply");
    assert.equal(o.sourceType, "web");

    const ref = app.db.run(
      "INSERT INTO messages (source_jid, message_id, source_name, source_type, ts, collected_at, via, text, content_hash) VALUES ('g@g.us','w1','Group','group',1,'t','live',?,'h')",
      "منحة APEX Science Scholarship 2027 ممولة بالكامل للطلاب. Deadline: 5 March 2027. قدم من هنا https://official.example.org/apply",
    ).id;
    await app.opportunities.process(ref);
    assert.equal(app.db.get("SELECT COUNT(*) n FROM opportunities WHERE state<>'archived'")!.n, 1, "one opportunity from two sources");

    app.opportunities.setState(o.id as number, "approved");
    deadline = "2027-04-01";
    app.db.run("UPDATE web_items SET checked_at='2000-01-01T00:00:00Z'");
    assert.equal((await app.web.collect(id)).updated, 1);
    assert.equal(app.opportunities.get(o.id as number).state, "needs_verification");
    app.db.run("UPDATE web_items SET checked_at='2000-01-01T00:00:00Z'");
    assert.equal((await app.web.collect(id)).updated, 0, "unchanged pages do nothing");

    app.web.remove(id);
    assert.equal(app.db.get("SELECT COUNT(*) n FROM opportunities")!.n, 1);
  } finally {
    app.db.close();
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
