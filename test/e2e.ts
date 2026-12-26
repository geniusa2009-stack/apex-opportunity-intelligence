/** Browser end-to-end run in Chrome against the real server with the SIMULATED provider and synthetic data. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { chromium, type Page } from "playwright-core";

import { ARABIC } from "./fixtures.js";

const PORT = 4899;
const BASE = `http://127.0.0.1:${PORT}`;
const shots = path.resolve("docs/screenshots");
mkdirSync(shots, { recursive: true });
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "dist/src/main.js", "run"], {
  env: { ...process.env, APEX_HOME: mkdtempSync(path.join(os.tmpdir(), "apex-e2e-")), APEX_PORT: String(PORT), APEX_PROVIDER: "fake", APEX_KEY_FILE: "1", APEX_FAKE_PAIR_MS: "2500" },
  stdio: ["ignore", "ignore", "inherit"],
});
const done: string[] = [];
const step = (name: string) => done.push(name);

const overflow = (page: Page) => page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth") as Promise<number>;
const goto = async (page: Page, id: string) => {
  await page.evaluate(`location.hash = "#/${id}"`);
  await page.waitForSelector(`nav a.on[data-page="${id}"]`);
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(450);
};

try {
  for (let i = 0; ; i++) {
    try {
      await fetch(BASE + "/api/session");
      break;
    } catch {
      assert.ok(i < 50, "server did not start");
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("dialog", (d) => void d.accept());

  await page.goto(BASE);
  assert.equal(await page.getAttribute("html", "dir"), "rtl");
  await page.click(".auth button[type=button]");
  await page.fill("input[type=password]", randomBytes(12).toString("hex"));
  await page.click(".auth button.primary");
  await page.waitForSelector("aside");
  step("first-run password and login");

  await goto(page, "accounts");
  await page.fill("input[name=label]", "Main (simulated)");
  await page.selectOption(".content form select[name=role]", "both");
  await page.click(".content form button.primary");
  await page.waitForSelector("img.qr");
  await page.screenshot({ path: path.join(shots, "accounts-qr.png") });
  await page.waitForSelector(".pill.ok");
  await page.waitForSelector("img.qr", { state: "detached" });
  step("QR shown in dashboard, then connected (live update)");

  await goto(page, "sources");
  await page.selectOption("select[name=type]", "group");
  await page.selectOption("select[name=accountId]", { index: 1 });
  await page.waitForSelector("select[name=value] option[value='120000000001@g.us']", { state: "attached" });
  await page.selectOption("select[name=value]", "120000000001@g.us");
  await page.click(".content form button.primary");
  await page.waitForSelector("td >> text=Simulated scholarships group");
  step("group source added from discovery");

  const inject = (id: string, text: string) =>
    page.evaluate(async ([id, text]) => {
      const w = globalThis as unknown as { api: (p: string, m: string, b: object) => Promise<unknown> };
      await w.api("/api/test/message", "POST", { accountId: 1, jid: "120000000001@g.us", id, text });
    }, [id, text] as const);
  await inject("a", ARABIC);
  await inject("b", "Global Youth Robotics Competition 2027\nOpen to students ages 14-18 from all countries.\nFree to apply. Deadline: 15 March 2027\nRegister: https://example.org/robotics");
  await inject("c", "Summer Internship Program in Data Analysis\nPaid internship for university students.\nApply by 1 April 2027 https://example.org/internship");
  await inject("d", ARABIC);
  await page.waitForTimeout(900);

  await goto(page, "review");
  assert.equal(await page.locator("article.opp").count(), 3);
  await page.screenshot({ path: path.join(shots, "review.png") });
  await page.locator("article.opp h3", { hasText: "منحة الحكومة التركية" }).click();
  await page.waitForSelector("dialog .original");
  await page.screenshot({ path: path.join(shots, "opportunity-detail.png") });
  await page.fill("dialog input[name=organization]", "جهة معدلة");
  await page.click("dialog form button.primary");
  await page.waitForSelector("dialog td >> text=organization");
  await page.click("dialog .row button.primary");
  await page.waitForSelector("dialog .pill.ok");
  await page.click("dialog button >> text=Close");
  step("review: 3 opportunities, duplicate merged away, edited and approved");

  await goto(page, "publishing");
  await page.selectOption("select[name=accountId]", { index: 1 });
  await page.selectOption("select[name=value]", "120000000002@g.us");
  await page.fill("input[name=category]", "Students");
  await page.locator("form", { has: page.locator("select[name=value]") }).locator("button.primary").click();
  await page.waitForSelector("input[name=dest]");
  await page.selectOption("select[name=opportunityId]", { index: 1 });
  for (let i = 0; !(await page.inputValue("textarea[name=body]")).includes("APEX Discover"); i++) {
    assert.ok(i < 100, "preview did not load");
    await page.waitForTimeout(100);
  }
  await page.check("input[name=dest]");
  await page.locator("form", { has: page.locator("textarea[name=body]") }).locator("button.primary").click();
  await page.waitForSelector("td .pill >> text=queued");
  await page.waitForTimeout(3500);
  assert.equal(await page.locator("td .pill", { hasText: "sent" }).count(), 0, "emergency stop holds the queue");
  await page.click("button >> text=Release stop");
  await page.waitForSelector("td .pill >> text=sent", { timeout: 10_000 });
  await page.screenshot({ path: path.join(shots, "publishing.png"), fullPage: true });
  step("publishing: held by emergency stop, then sent once (simulated)");

  await goto(page, "rules");
  await page.click("button >> text=New rule");
  await page.fill("input[name=name]", "Scholarships to review");
  await page.check("input[name=categories][value=scholarship]");
  await page.selectOption("select[name=setState]", "ready_for_review");
  await page.click("button >> text=Dry run");
  await page.waitForSelector("text=matched");
  await page.screenshot({ path: path.join(shots, "rules.png"), fullPage: true });
  step("rule dry run");

  const ids = ["command", "accounts", "sources", "groups", "contacts", "intelligence", "library", "review", "publishing", "rules", "audit", "health", "settings"];
  for (const lang of ["en", "ar"]) {
    if (lang === "ar") await page.click("header button >> text=العربية");
    assert.equal(await page.getAttribute("html", "dir"), lang === "ar" ? "rtl" : "ltr");
    for (const id of ids) {
      await goto(page, id);
      assert.ok((await overflow(page)) <= 1, `${lang} ${id} overflows`);
      await page.screenshot({ path: path.join(shots, `${lang}-${id}.png`) });
    }
  }
  step("all 13 sections render in English LTR and Arabic RTL without horizontal overflow");

  await page.setViewportSize({ width: 390, height: 844 });
  for (const id of ids) {
    await goto(page, id);
    assert.ok((await overflow(page)) <= 1, `mobile ${id} overflows by ${await overflow(page)}`);
    if (id === "command" || id === "review") await page.screenshot({ path: path.join(shots, `mobile-${id}.png`) });
  }
  step("all sections fit a 390px screen");
  assert.deepEqual(errors, []);
  step("no console errors");
  await browser.close();
} finally {
  server.kill("SIGTERM");
  process.stdout.write(done.map((d) => "PASS " + d).join("\n") + "\n");
}
