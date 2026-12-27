/** Localhost-only HTTP server: login, CSRF, static dashboard, API and live events. */
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createApi } from "./api.js";
import type { App } from "./app.js";

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public");
const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/i18n.js": ["i18n.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/logo.jpg": ["logo.jpg", "image/jpeg"],
};
const HEADERS = {
  "content-security-policy": "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};
const SESSION_MS = 12 * 3600_000;
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export function createServer(app: App, port: number): http.Server {
  const api = createApi(app);
  const { db } = app;
  const streams = new Set<http.ServerResponse>();
  const pending = new Set<string>();
  let flush: NodeJS.Timeout | undefined;
  const failures: number[] = [];

  app.bus.on("changed", (topic: string) => {
    pending.add(topic);
    flush ??= setTimeout(() => {
      for (const res of streams) res.write(`data: ${JSON.stringify([...pending])}\n\n`);
      pending.clear();
      flush = undefined;
    }, 300);
  });
  const heartbeat = setInterval(() => streams.forEach((r) => r.write(": ping\n\n")), 20_000).unref();

  const send = (res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...HEADERS, "content-type": "application/json; charset=utf-8", ...extra });
    res.end(JSON.stringify(body ?? {}));
  };

  const session = (req: http.IncomingMessage) => {
    const token = /(?:^|;\s*)apex_session=([a-f0-9]{64})/.exec(req.headers.cookie ?? "")?.[1];
    return token ? db.get<{ csrf: string }>("SELECT csrf FROM web_sessions WHERE token_hash=? AND expires>?", hashToken(token), Date.now()) : undefined;
  };

  const login = (res: http.ServerResponse, secure: boolean) => {
    const token = randomBytes(32).toString("hex");
    const csrf = randomBytes(24).toString("hex");
    db.run("DELETE FROM web_sessions WHERE expires<?", Date.now());
    db.run("INSERT INTO web_sessions VALUES (?,?,?)", hashToken(token), csrf, Date.now() + SESSION_MS);
    send(res, 200, { csrf }, { "set-cookie": `apex_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure ? "; Secure" : ""}` });
  };

  const readBody = async (req: http.IncomingMessage, limit = 200_000): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error("request too large");
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? (JSON.parse(raw) as unknown) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid request body");
    return body as Record<string, unknown>;
  };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Host check stops DNS rebinding; Origin check stops other sites.
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    // APEX_PUBLIC_HOST is the HTTPS name of a reverse proxy on the same machine
    const remote = process.env.APEX_PUBLIC_HOST;
    if (!hosts.includes(req.headers.host ?? "") && !(remote && req.headers.host === remote)) return send(res, 421, { error: "wrong host" });
    const origins = [...hosts.map((h) => `http://${h}`), ...(remote ? [`https://${remote}`] : [])];
    if (req.headers.origin && !origins.includes(req.headers.origin)) return send(res, 403, { error: "cross-origin request" });
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";

    const asset = method === "GET" ? STATIC[url.pathname] : undefined;
    if (asset) {
      res.writeHead(200, { ...HEADERS, "content-type": asset[1] });
      createReadStream(path.join(PUBLIC, asset[0])).pipe(res);
      return;
    }
    if (method !== "GET" && !String(req.headers["content-type"] ?? "").startsWith("application/json")) {
      return send(res, 415, { error: "JSON required" });
    }
    const admin = db.get<{ salt: string; hash: string }>("SELECT salt, hash FROM admin WHERE id=1");
    const current = session(req);
    if (url.pathname === "/api/session") {
      return send(res, 200, { setup: !admin, setupCode: !admin && Boolean(process.env.APEX_BIND), authenticated: Boolean(current), csrf: current?.csrf ?? null, simulated: app.simulated });
    }
    if (url.pathname === "/api/setup" && method === "POST") {
      if (admin) return send(res, 409, { error: "already set up" });
      const body = await readBody(req);
      const password = String(body.password ?? "");
      // on a public server the first visitor must not be able to claim the administrator account
      if (process.env.APEX_BIND) {
        const expected = process.env.APEX_SETUP_CODE ?? "";
        const given = String(body.code ?? "");
        if (failures.filter((at) => at > Date.now() - 300_000).length >= 5) return send(res, 429, { error: "too many attempts; wait five minutes" });
        if (expected.length < 16 || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
          failures.push(Date.now());
          return send(res, 403, { error: "wrong setup code (set APEX_SETUP_CODE, at least 16 characters, on the server)" });
        }
      }
      if (password.length < 10) return send(res, 400, { error: "use at least 10 characters" });
      const salt = randomBytes(16);
      db.run("INSERT INTO admin VALUES (1,?,?)", salt.toString("hex"), (await derive(password, salt, 64)).toString("hex"));
      db.audit("admin", "setup");
      return login(res, req.headers.host === remote);
    }
    if (url.pathname === "/api/login" && method === "POST") {
      while (failures.length && failures[0]! < Date.now() - 300_000) failures.shift();
      if (failures.length >= 5) return send(res, 429, { error: "too many attempts; wait five minutes" });
      const password = String((await readBody(req)).password ?? "");
      const ok = admin && timingSafeEqual(await derive(password, Buffer.from(admin.salt, "hex"), 64), Buffer.from(admin.hash, "hex"));
      if (!ok) {
        failures.push(Date.now());
        db.audit("anonymous", "login.failed");
        return send(res, 401, { error: "wrong password" });
      }
      db.audit("admin", "login");
      return login(res, req.headers.host === remote);
    }
    if (!current) return send(res, 401, { error: "sign in required" });
    if (method !== "GET" && req.headers["x-csrf"] !== current.csrf) return send(res, 403, { error: "invalid CSRF token" });
    if (url.pathname === "/api/logout") {
      db.run("DELETE FROM web_sessions WHERE csrf=?", current.csrf);
      streams.forEach((s) => s.end()); // other tabs reconnect only if still signed in
      streams.clear();
      return send(res, 200, {}, { "set-cookie": "apex_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
    }
    if (url.pathname === "/api/events") {
      res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream" });
      res.write(": ok\n\n");
      streams.add(res);
      req.on("close", () => streams.delete(res));
      return;
    }
    const media = /^\/media\/(\d+)$/.exec(url.pathname);
    if (media) {
      const row = api.media(Number(media[1]));
      const file = row?.media_path ? path.resolve(String(row.media_path)) : "";
      if (!file.startsWith(path.resolve(app.paths.media) + path.sep) || !existsSync(file)) return send(res, 404, { error: "not found" });
      const inline = /^image\/(jpeg|png|webp)$/.test(String(row!.media_mime));
      res.writeHead(200, {
        ...HEADERS,
        "content-type": inline ? String(row!.media_mime) : "application/octet-stream",
        "content-length": String(statSync(file).size),
        "content-disposition": inline ? "inline" : `attachment; filename="attachment-${media[1]}${path.extname(file)}"`,
      });
      createReadStream(file).pipe(res);
      return;
    }
    const poster = /^\/poster\/(\d+)$/.exec(url.pathname);
    if (poster) {
      const file = api.poster(Number(poster[1]));
      if (!file || !existsSync(file)) return send(res, 404, { error: "not found" });
      res.writeHead(200, { ...HEADERS, "content-type": file.endsWith(".png") ? "image/png" : "image/jpeg" });
      createReadStream(file).pipe(res);
      return;
    }
    const guide = /^\/doc\/(\d+)$/.exec(url.pathname);
    if (guide) {
      const file = api.guide(Number(guide[1]));
      if (!file || !existsSync(file)) return send(res, 404, { error: "not found" });
      res.writeHead(200, { ...HEADERS, "content-type": "application/pdf", "content-disposition": `attachment; filename="apex-guide-${guide[1]}.pdf"` });
      createReadStream(file).pipe(res);
      return;
    }
    const route = api.match(method, url.pathname);
    if (!route) return send(res, 404, { error: "not found" });
    const body = method === "GET" ? {} : await readBody(req, url.pathname.endsWith("/upload") ? 7_200_000 : 200_000);
    send(res, 200, await route.handler({ params: route.params, query: url.searchParams, body }));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "error";
      app.logger.warn("request_failed", { error });
      if (!res.headersSent) send(res, /UNIQUE constraint/.test(message) ? 409 : 400, { error: /UNIQUE constraint/.test(message) ? "already added" : message });
      else res.end();
    });
  });
  server.on("close", () => clearInterval(heartbeat));
  return server;
}
