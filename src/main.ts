/** apex-opportunity-intelligence CLI. */
import { execFileSync, spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createApp, importExport } from "./app.js";
import * as autostart from "./autostart.js";
import { Db, paths } from "./db.js";
import { createLogger } from "./logger.js";
import { acquireLock, alivePid } from "./runtime.js";
import { createServer } from "./server.js";

const P = paths();
const PORT = Number(process.env.APEX_PORT) || 4817;
const SELF = fileURLToPath(import.meta.url);
process.stdout.on("error", () => {}); // e.g. piped into `head`
const say = (line: string): void => {
  process.stdout.write(line + "\n");
};
/** The LaunchAgent belongs to the real data folder only. */
const managed = (): boolean => !process.env.APEX_HOME && process.platform === "darwin" && autostart.installed();
const agentPlist = (): string => {
  // the Homebrew "opt" link survives upgrades; the versioned Cellar path does not
  const stable = "/opt/homebrew/opt/node@22/bin/node";
  return autostart.plist(existsSync(stable) ? stable : process.execPath, SELF, P.log);
};

async function run(): Promise<void> {
  // Render tells a service its own public name
  process.env.APEX_PUBLIC_HOST ||= process.env.RENDER_EXTERNAL_HOSTNAME ?? "";
  if (process.env.APEX_BIND && !process.env.APEX_PUBLIC_HOST) throw new Error("APEX_BIND needs APEX_PUBLIC_HOST, the HTTPS name of the dashboard");
  const release = acquireLock(P.lock);
  const logger = createLogger();
  const app = createApp({ logger });
  const server = createServer(app, PORT);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // APEX_BIND is for a container behind the host's HTTPS proxy; on a computer the dashboard stays local
    server.listen(PORT, process.env.APEX_BIND || "127.0.0.1", resolve);
  });
  await app.start();
  logger.info("started", { port: PORT, simulated: app.simulated });
  const shutdown = () => {
    app.stop();
    server.close();
    setTimeout(() => {
      app.db.close();
      release();
      process.exit(0);
    }, 400);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.on("unhandledRejection", (reason) => logger.error("unhandled_rejection", { error: reason }));
}

function start(): void {
  const running = alivePid(P.lock);
  if (running) return say(`Already running (pid ${running}): http://127.0.0.1:${PORT}`);
  mkdirSync(path.dirname(P.log), { recursive: true, mode: 0o700 });
  if (managed() && autostart.loaded()) {
    autostart.kickstart();
    return say(`Started by launchd: http://127.0.0.1:${PORT}`);
  }
  if (existsSync(P.log) && statSync(P.log).size > 5 * 1024 * 1024) renameSync(P.log, P.log + ".1");
  const fd = openSync(P.log, "a", 0o600);
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--max-old-space-size=384", SELF, "run"], { detached: true, stdio: ["ignore", fd, fd] });
  child.unref();
  closeSync(fd);
  say(`Started (pid ${child.pid}): http://127.0.0.1:${PORT}`);
}

async function stop(): Promise<void> {
  const pid = alivePid(P.lock);
  if (!pid) return say("Not running.");
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 50 && alivePid(P.lock); i++) await new Promise((r) => setTimeout(r, 100));
  say("Stopped.");
}

function status(): void {
  const pid = alivePid(P.lock);
  say(pid ? `running (pid ${pid}) at http://127.0.0.1:${PORT}` : "stopped");
  if (pid) {
    const [rss, cpu] = execFileSync("ps", ["-o", "rss=,%cpu=", "-p", String(pid)]).toString().trim().split(/\s+/);
    say(`memory (resident): ${Math.round(Number(rss) / 1024)} MB, cpu: ${cpu}%`);
  }
  say(`data: ${P.home}`);
  say(`automatic start: ${managed() ? (autostart.loaded() ? "enabled" : "installed, not loaded") : "disabled"}`);
}

async function main(): Promise<void> {
  process.umask(0o077);
  const [command = "status", arg] = process.argv.slice(2);
  if (command === "run") return run();
  if (command === "start") return start();
  if (command === "stop") return stop();
  if (command === "restart") {
    await stop();
    return start();
  }
  if (command === "status") return status();
  if (command === "autostart") {
    if (process.platform !== "darwin") throw new Error("macOS only");
    if (arg === "print") return say(agentPlist());
    if (process.env.APEX_HOME) throw new Error("unset APEX_HOME first");
    if (arg === "enable") {
      await stop(); // one instance only
      autostart.enable(agentPlist());
      return say(`Enabled: starts at login and after a crash. File: ${autostart.plistPath()}`);
    }
    if (arg === "disable") {
      autostart.disable();
      return say("Disabled and stopped. Run `npm start` to start it by hand.");
    }
    return say(`automatic start: ${autostart.installed() ? (autostart.loaded() ? "enabled" : "installed, not loaded") : "disabled"}`);
  }
  if (command === "logs") return say(existsSync(P.log) ? readFileSync(P.log, "utf8").split("\n").slice(-40).join("\n") : "no logs yet");
  if (command === "backup") {
    const db = new Db(P.db);
    say(db.backup(P.backups));
    return db.close();
  }
  if (command === "restore") {
    if (alivePid(P.lock)) throw new Error("stop the server first");
    if (!arg || !existsSync(arg)) throw new Error("usage: restore <backup file>");
    if (existsSync(P.db)) copyFileSync(P.db, P.db + ".before-restore");
    rmSync(P.db + "-wal", { force: true });
    rmSync(P.db + "-shm", { force: true });
    copyFileSync(arg, P.db);
    return say("Restored. The previous database is at " + P.db + ".before-restore");
  }
  if (command === "import") {
    if (alivePid(P.lock)) throw new Error("stop the server first");
    if (!arg) throw new Error("usage: import <messages.json>");
    const app = createApp({ logger: createLogger("warn") });
    const result = importExport(app, arg);
    await app.ingest.kick();
    app.db.close();
    return say(`Imported ${result.imported}, already present ${result.skipped}.`);
  }
  if (command === "reset-password") {
    const db = new Db(P.db);
    db.run("DELETE FROM admin");
    db.run("DELETE FROM web_sessions");
    db.close();
    return say("Password cleared; set a new one in the dashboard.");
  }
  throw new Error("commands: start | stop | restart | status | logs | run | autostart enable|disable|status|print | backup | restore | import | reset-password");
}

main().catch((error: unknown) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exit(1);
});
