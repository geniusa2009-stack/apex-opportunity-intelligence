/** Presses every dashboard control and checks the server's state afterwards. SIMULATED WhatsApp. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { chromium } from "playwright-core";

import { ARABIC } from "./fixtures.js";

const PORT = 4897;
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "dist/src/main.js", "run"], {
  env: { ...process.env, APEX_HOME: mkdtempSync(path.join(os.tmpdir(), "apex-ctl-")), APEX_PORT: String(PORT), APEX_PROVIDER: "fake", APEX_KEY_FILE: "1", APEX_FAKE_PAIR_MS: "700" },
  stdio: ["ignore", "ignore", "ignore"],
});
const done: string[] = [];
const calls = new Set<string>();

try {
  await new Promise((r) => setTimeout(r, 900));
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith("/api/") && pathname !== "/api/test/message") calls.add(`${r.method()} ${pathname.replace(/\/\d+/g, "/:id")}`);
  });
  page.setDefaultTimeout(30_000);

  const api = <T>(p: string, method = "GET", body?: object) =>
    page.evaluate(([p, m, b]) => (globalThis as unknown as { api: (p: string, m: string, b?: object) => Promise<unknown> }).api(p as string, m as string, b as object), [p, method, body] as const) as Promise<T>;
  type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const until = async (name: string, check: () => Promise<boolean>) => {
    for (let i = 0; i < 300; i++) {
      if (await check()) return void done.push(name);
      await page.waitForTimeout(100);
    }
    throw new Error("control had no effect: " + name + " | toast: " + (await page.locator("#toast").innerText()));
  };
  const goto = async (id: string) => {
    await page.evaluate(`location.hash = "#/${id}"`);
    await page.waitForSelector(`nav a.on[data-page="${id}"]`);
    await page.waitForTimeout(350);
  };
  const press = (name: string, scope = ".content") => page.locator(scope).getByRole("button", { name, exact: true }).first().click();
  const accounts = () => api<Row[]>("/api/accounts");
  const opportunities = () => api<Row[]>("/api/opportunities");
  const formWith = (selector: string) => page.locator(".content form", { has: page.locator(selector) });

  const password = randomBytes(12).toString("hex");
  await page.goto(`http://127.0.0.1:${PORT}`);
  await page.waitForTimeout(1500);
  if (!(await page.locator(".auth").count())) throw new Error("no sign-in screen: " + errors.join("; ") + (await page.content()).slice(0, 600));
  await page.click(".auth button[type=button]");
  await page.fill("input[type=password]", password);
  await page.click(".auth button.primary");
  await page.waitForSelector("aside");

  // accounts
  await goto("accounts");
  for (const [n, label] of ["One", "Two"].entries()) {
    await page.fill("input[name=label]", label);
    await page.selectOption(".content form select[name=role]", "both");
    await formWith("input[name=label]").locator("button.primary").dblclick();
    await until(`add account ${label} (double click adds one)`, async () => (await accounts()).length === n + 1 && (await accounts())[n]!.state === "connected");
    await page.waitForTimeout(400);
  }
  const card = (label: string) => `section.card:has(h2:text-is("${label}"))`;
  await page.selectOption(`${card("Two")} select[name=role]`, "collect");
  await until("change role", async () => (await accounts())[1]!.role === "collect");
  await press("Make primary", card("Two"));
  await until("make primary", async () => (await accounts())[1]!.primary === true);
  await press("Disconnect", card("Two"));
  await until("disconnect", async () => (await accounts())[1]!.state === "disconnected");
  await press("Reconnect", card("Two"));
  await until("reconnect", async () => (await accounts())[1]!.state === "connected");
  await press("Replace number", card("One"));
  await press("Cancel replacement", card("One"));
  await until("replace and cancel", async () => (await accounts())[0]!.replacing === false);
  const oldPhone = (await accounts())[0]!.phone;

  // discovery and sources
  await goto("groups");
  await page.selectOption("select[name=account]", "1");
  await press("Load");
  await press("Collect from this");
  await until("collect from discovered group", async () => (await api<Row[]>("/api/sources")).length === 1);
  await goto("sources");
  for (const [type, value] of [["channel", "https://whatsapp.com/channel/ABCD1234"], ["dm", "201234567891"]] as const) {
    await page.selectOption("select[name=accountId]", "1");
    await page.selectOption("select[name=type]", type);
    await page.fill("input[name=value]", value);
    await formWith("select[name=accountId]").locator("button.primary").click();
    await until(`add ${type} source`, async () => (await api<Row[]>("/api/sources")).some((s) => s.type === type));
    await page.waitForTimeout(400);
  }
  const inject = (id: string, text: string) => api("/api/test/message", "POST", { accountId: 1, jid: "120000000001@g.us", id, text });
  await inject("a", ARABIC);
  await inject("b", "Global Youth Robotics Competition 2027\nOpen to students from all countries. Deadline: 15 March 2027\nhttps://example.org/robotics");
  await inject("c", "Summer Internship Program in Data Analysis\nPaid internship for students. Apply by 1 April 2027 https://example.org/internship");
  await until("three opportunities collected", async () => (await opportunities()).length === 3);
  const row = `tr:has-text("120000000001@g.us")`;
  await press("Disable", row);
  await until("disable source", async () => !(await api<Row[]>("/api/sources"))[0]!.enabled);
  await press("Enable", row);
  await until("enable source", async () => Boolean((await api<Row[]>("/api/sources"))[0]!.enabled));
  await press("Filters", row);
  await page.fill("dialog input[name=keywords]", "scholarship, منحة");
  await page.click("dialog form button.primary");
  await until("save filters", async () => (await api<Row[]>("/api/sources"))[0]!.keywords.includes("scholarship"));
  await page.waitForTimeout(300);
  await press("Request older messages", row);
  await until("request older messages", async () => (await api<{ audit: Row[] }>("/api/audit")).audit.some((a) => a.action === "history.requested"));
  await press("Fetch recent posts", `tr:has-text("@newsletter")`);
  await press("Remove", `tr:has-text("201234567891")`);
  await until("remove source", async () => (await api<Row[]>("/api/sources")).length === 2);
  await goto("contacts");
  await goto("intelligence");
  await press("Reprocess skipped messages");
  await page.waitForTimeout(400);

  // library filters
  await goto("library");
  const cards = () => page.locator("article.opp").count();
  await page.fill("input[type=search]", "Robotics");
  await until("search", async () => (await cards()) === 1);
  await page.fill("input[type=search]", "");
  await page.selectOption("select[name=category]", "internship");
  await until("category filter", async () => (await cards()) === 1);
  await page.selectOption("select[name=category]", "");
  await page.selectOption("select[name=state]", "archived");
  await until("state filter", async () => (await cards()) === 0);
  await page.selectOption("select[name=state]", "");
  await page.selectOption("select[name=sort]", "deadline");
  await until("sort", async () => (await page.locator("article.opp h3").first().innerText()).includes("منحة"));

  // detail actions
  const state = async (id: number) => (await opportunities()).find((o) => o.id === id)!;
  await goto("review");
  await page.locator("article.opp h3", { hasText: "Internship" }).click();
  await press("Mark verified", "dialog");
  await until("mark verified", async () => (await state(3)).verification === "verified");
  await press("Mark unverified", "dialog");
  await until("mark unverified", async () => (await state(3)).verification === "unverified");
  await press("Reject", "dialog");
  await until("reject", async () => (await state(3)).state === "rejected");
  await press("Archive", "dialog");
  await until("archive", async () => (await state(3)).state === "archived");
  await page.fill("dialog input[name=into]", "2");
  await press("Merge", "dialog");
  await until("merge", async () => (await api<Row>("/api/opportunities/2")).attributions.length === 2);
  await goto("review");
  await page.locator("article.opp", { hasText: "منحة" }).locator("input[type=checkbox]").check();
  await press("Approve");
  await until("bulk approve", async () => (await state(1)).state === "approved");

  // publishing
  await goto("publishing");
  const destination = async (type: string, value: string) => {
    await page.selectOption("select[name=accountId]", "1");
    await page.selectOption("select[name=type]", type);
    if (type === "group") await page.selectOption("select[name=value]", value);
    else await page.fill("input[name=value]", value);
    if (type === "contact") {
      await page.check("input[name=consent]");
      await page.fill("input[name=consentNote]", "asked by message");
    }
    await formWith("[name=value]").locator("button.primary").click();
    await until(`add ${type} destination`, async () => (await api<Row[]>("/api/destinations")).some((d) => d.type === type));
    await page.waitForTimeout(400);
  };
  await destination("group", "120000000002@g.us");
  await destination("contact", "201234567891");
  await page.selectOption("select[name=opportunityId]", "1");
  await page.selectOption("select[name=lang]", "en");
  await until("English preview", async () => (await page.inputValue("textarea[name=body]")).includes("Deadline"));
  const later = new Date(Date.now() + 86_400_000);
  await page.fill("input[name=scheduledAt]", new Date(later.getTime() - later.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  for (const box of await page.locator("input[name=dest]").all()) await box.check();
  await press("Review and publish");
  const jobs = () => api<Row[]>("/api/jobs");
  await until("schedule to two destinations", async () => (await jobs()).length === 2 && (await state(1)).state === "scheduled");
  await page.waitForTimeout(500);
  await press("Pause");
  await until("pause job", async () => (await jobs()).some((j) => j.status === "paused"));
  await press("Resume");
  await until("resume job", async () => (await jobs()).every((j) => j.status === "queued"));
  await press("Cancel");
  await until("cancel job", async () => (await jobs()).some((j) => j.status === "cancelled"));
  await press("Release stop");
  await until("release stop", async () => (await api<Row>("/api/settings")).emergencyStop === false);
  await page.waitForTimeout(300);
  await press("Emergency stop");
  await until("emergency stop", async () => (await api<Row>("/api/settings")).emergencyStop === true);
  const destinations = () => api<Row[]>("/api/destinations");
  const groupRow = `tr:has(button):has-text("Simulated publishing group")`;
  await press("Disable", groupRow);
  await until("disable destination", async () => !(await destinations()).find((d) => d.type === "group")!.enabled);
  await press("Enable", groupRow);
  await until("enable destination", async () => (await destinations()).find((d) => d.type === "group")!.enabled);
  await press("Mark opted out");
  await until("mark opted out", async () => (await destinations()).some((d) => d.optedOut));
  await press("Remove", groupRow);
  await until("remove destination", async () => (await destinations()).length === 1);

  // rules
  await goto("rules");
  const rules = () => api<Row[]>("/api/rules");
  await press("New rule");
  await page.fill("input[name=name]", "r1");
  await press("Save");
  await until("save rule", async () => (await rules()).length === 1);
  await page.waitForTimeout(400);
  await press("Resume");
  await until("enable rule", async () => Boolean((await rules())[0]!.enabled));
  await press("Pause");
  await until("pause rule", async () => !(await rules())[0]!.enabled);
  await press("Edit");
  await page.fill("input[name=name]", "r2");
  await press("Save");
  await until("edit rule", async () => (await rules())[0]!.name === "r2");
  await page.waitForTimeout(400);
  await press("Delete");
  await until("delete rule", async () => (await rules()).length === 0);

  // health, audit, settings
  await goto("audit");
  await goto("health");
  await press("Back up now");
  await until("back up now", async () => (await api<Row>("/api/system")).backups.length >= 1);
  await goto("settings");
  const saveWith = async (field: string, value: string, key: string, expected: unknown) => {
    await page.fill(`.content [name=${field}]`, value);
    await formWith(`[name=${field}]`).locator("button.primary").click();
    await until(`save ${key}`, async () => (await api<Row>("/api/settings"))[key] === expected);
    await page.waitForTimeout(400);
  };
  await saveWith("maxPerHour", "7", "maxPerHour", 7);
  await saveWith("channelPollMinutes", "9", "channelPollMinutes", 9);
  await saveWith("templateEn", "{title}\nDeadline: {deadline}", "templateEn", "{title}\nDeadline: {deadline}");
  await page.selectOption("select[name=aiProvider]", "openai");
  await page.fill("input[name=aiBaseUrl]", "http://127.0.0.1:9/v1");
  await saveWith("aiModel", "none-such", "aiModel", "none-such");
  await press("Test AI (sends one sample post)");
  await until("AI test reports failure honestly", async () => (await page.locator("#toast.bad").count()) === 1);
  await page.selectOption("select[name=ui]", "ar");
  await until("language from settings", async () => (await page.getAttribute("html", "dir")) === "rtl");
  await page.click("header button >> text=English");
  await press("Emergency stop", "header");
  await press("Sign out", "header");
  await page.waitForSelector(".auth");
  await page.fill("input[type=password]", password);
  await page.click(".auth button.primary");
  await until("sign out and sign in", async () => (await page.locator("aside").count()) === 1);

  // replacing and removing an account keeps everything collected
  await goto("accounts");
  const before = { o: (await opportunities()).length, s: (await api<Row[]>("/api/sources")).length, d: (await destinations()).length };
  await press("Replace number", card("One"));
  await until("replace number", async () => (await accounts())[0]!.phone !== oldPhone && !(await accounts())[0]!.replacing);
  assert.deepEqual({ o: (await opportunities()).length, s: (await api<Row[]>("/api/sources")).length, d: (await destinations()).length }, before);
  await press("Remove", card("Two"));
  await until("remove account", async () => (await accounts()).length === 1 && (await accounts())[0]!.primary);
  assert.deepEqual(errors, []);
  await browser.close();
} finally {
  server.kill("SIGTERM");
  process.stdout.write(`${done.length} control effects verified\n${done.join("; ")}\n\nAPI calls made by the UI (${calls.size}):\n${[...calls].sort().join("\n")}\n`);
}
