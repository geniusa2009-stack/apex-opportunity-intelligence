/* global fetch, Buffer, console, process, setTimeout */
// Drives a running container through its real HTTP API.
// `first` sets it up and builds an APEX ONE guide; `after` checks a restarted container kept everything.
// WhatsApp is the SIMULATED provider here: this proves the container, not a WhatsApp link.
import { readFileSync, writeFileSync } from "node:fs";

const BASE = "http://localhost:4817";
const phase = process.argv[2];
const code = process.env.SMOKE_SETUP_CODE;
const password = process.env.SMOKE_PASSWORD;
let cookie = "";
let csrf = "";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, method = "GET", body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { cookie, "x-csrf": csrf, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  const bytes = Buffer.from(await res.arrayBuffer());
  const json = String(res.headers.get("content-type")).includes("json") ? JSON.parse(bytes.toString()) : null;
  return { status: res.status, json, bytes };
}
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
  if (!ok) process.exit(1);
}
async function until(name, get, ok, seconds = 240) {
  for (let i = 0; i < seconds; i++) {
    const value = await get().catch(() => null);
    if (value !== null && ok(value)) return value;
    await sleep(1000);
  }
  check(name, false, "timed out");
}

const session = await until("server answers", async () => (await call("/api/session")).json, Boolean, 90);

if (phase === "first") {
  check("fresh server asks for setup with a code", session.setup === true && session.setupCode === true);
  check("nothing readable before sign-in", (await call("/api/opportunities")).status === 401);
  check("wrong setup code refused", (await call("/api/setup", "POST", { password, code: "x".repeat(code.length) })).status === 403);
  const setup = await call("/api/setup", "POST", { password, code });
  check("administrator created with the code", setup.status === 200);
  csrf = setup.json.csrf;
  const account = (await call("/api/accounts", "POST", { label: "smoke", role: "both" })).json.id;
  await until("simulated account connects", async () => (await call("/api/accounts")).json, (a) => a[0]?.state === "connected", 30);
  await call("/api/sources", "POST", { accountId: account, type: "group", value: "120000000001@g.us" });
  await call("/api/test/message", "POST", {
    accountId: account,
    jid: "120000000001@g.us",
    id: "smoke-1",
    text: "منحة تجريبية للطلاب العرب 2027\nمنحة كاملة للبكالوريوس. آخر موعد للتقديم: 15 March 2027\nhttps://example.org/apply",
  });
  const list = await until("message becomes an opportunity", async () => (await call("/api/opportunities")).json, (l) => l.length === 1, 30);
  const id = list[0].id;
  const studio = (await call("/api/studio")).json;
  check("APEX ONE is available in the container", studio.guides === true);
  check("guide build accepted", (await call(`/api/studio/${id}/guide`, "POST", {})).status === 200);
  const guide = await until(
    "guide finishes",
    async () => (await call("/api/studio")).json.items[0].guide,
    (g) => g && g.status !== "building",
  );
  check("APEX ONE built the guide on Linux", guide.status === "ready", `${guide.pages} pages; checks: ${guide.checks.map((c) => c.severity + ":" + (c.code ?? c.message)).join(", ") || "none"}${guide.error ? "; " + guide.error : ""}`);
  const pdf = await call(`/doc/${id}`);
  check("PDF downloads", pdf.status === 200 && pdf.bytes.subarray(0, 5).toString() === "%PDF-", `${pdf.bytes.length} bytes`);
  writeFileSync("smoke-guide.pdf", pdf.bytes);
  writeFileSync("smoke-state.json", JSON.stringify({ id, size: pdf.bytes.length }));
} else {
  const before = JSON.parse(readFileSync("smoke-state.json", "utf8"));
  check("restarted server keeps the administrator", session.setup === false);
  const login = await call("/api/login", "POST", { password });
  check("sign-in works after restart", login.status === 200);
  csrf = login.json.csrf;
  const list = (await call("/api/opportunities")).json;
  check("opportunity kept, not duplicated", list.length === 1 && list[0].id === before.id);
  const pdf = await call(`/doc/${before.id}`);
  check("PDF kept", pdf.status === 200 && pdf.bytes.length === before.size);
  await until("account reconnects by itself", async () => (await call("/api/accounts")).json, (a) => a[0]?.state === "connected", 30);
  check("account reconnects by itself", true);
}
