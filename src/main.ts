/** apex-whatsapp-collector CLI. */
import { spawn, execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { postsFromReply, recentPostsQuery } from "./channels.js";
import { createCollector } from "./collector.js";
import { addSource, loadConfig, paths, type SourceType } from "./config.js";
import { connect, isPaired } from "./connection.js";
import { discoveryCode, matchDiscoveryMessage } from "./discover.js";
import { ensurePrivateDir, writeFileAtomic } from "./fsutil.js";
import { createLogger } from "./logger.js";
import { acquireLock, alivePid } from "./runtime.js";
import { Store } from "./store.js";

const P = paths();
const SELF = fileURLToPath(import.meta.url);
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];
const logger = createLogger();
const say = (line: string): void => {
  process.stdout.write(line + "\n");
};

async function prepare(): Promise<void> {
  for (const dir of [P.home, P.auth, P.media, P.exports, path.dirname(P.logs), path.dirname(P.db)]) await ensurePrivateDir(dir);
}

async function requirePaired(): Promise<void> {
  if (!(await isPaired(P.auth))) throw new Error("not paired yet; run `npm run pair`");
}

async function run(): Promise<void> {
  await requirePaired();
  const release = acquireLock(P.lock);
  const config = loadConfig(P.config);
  const store = new Store(P.db);
  const collector = createCollector(config, store, P.media, logger);
  const channels = config.sources.filter((s) => s.type === "channel");
  let state = "connecting";
  let channelError: string | null = null;
  let timers: NodeJS.Timeout[] = [];
  const clear = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };
  const writeStatus = () =>
    void writeFileAtomic(
      P.status,
      JSON.stringify({ pid: process.pid, state, channelError, updated_at: new Date().toISOString(), sources: config.sources.length, counters: collector.counters }),
    ).catch(() => undefined);
  setInterval(writeStatus, 10_000);

  const shutdown = (reason: string) => {
    state = reason;
    clear();
    connection.stop();
    writeStatus();
    setTimeout(() => {
      store.close();
      release();
      process.exit(0); // exit 0 also keeps launchd from restarting a fatal state
    }, 500);
  };

  const connection = await connect({
    authDir: P.auth,
    logger,
    onMessage: (m) => collector.handle(m, "live"),
    onClose: () => {
      state = "disconnected";
      clear();
      writeStatus();
    },
    onFatal: (reason) => {
      logger.error("fatal", { reason });
      shutdown(reason);
    },
    onOpen: (sock) => {
      state = "connected";
      writeStatus();
      void collector.retryMedia();
      const subscribe = async (jid: string): Promise<void> => {
        let seconds = 300;
        try {
          seconds = Number((await sock.subscribeNewsletterUpdates(jid))?.duration) || seconds;
        } catch (error) {
          channelError = "live subscription failed";
          logger.warn("channel_subscribe_failed", { error });
        }
        timers.push(setTimeout(() => void subscribe(jid), Math.max(60, seconds - 30) * 1000));
      };
      const fetchPosts = async (jid: string): Promise<void> => {
        try {
          const { proto } = await import("baileys");
          const reply: unknown = await sock.query(recentPostsQuery(jid, 20, sock.generateMessageTag()), 30_000);
          const posts = postsFromReply(reply, jid, (bytes) => proto.Message.decode(bytes) as unknown as Record<string, unknown>);
          channelError = null;
          logger.info("channel_fetch", { posts: posts.length });
          posts.forEach((post) => collector.handle(post, "fetch"));
        } catch (error) {
          channelError = "history fetch failed";
          logger.warn("channel_fetch_failed", { error });
        }
        timers.push(setTimeout(() => void fetchPosts(jid), config.channelPollMinutes * 60_000));
      };
      for (const channel of channels) {
        void subscribe(channel.id);
        void fetchPosts(channel.id);
      }
    },
  });
  logger.info("started", { sources: config.sources.length });
  process.once("SIGINT", () => shutdown("stopped"));
  process.once("SIGTERM", () => shutdown("stopped"));
}

async function pair(): Promise<void> {
  if (await isPaired(P.auth)) return say("Already paired. To re-pair: unlink the device on the phone, then delete " + P.auth);
  const release = acquireLock(P.lock);
  const done = (code: number, message: string) => {
    say(message);
    connection.stop();
    setTimeout(() => {
      release();
      process.exit(code);
    }, 500);
  };
  const connection = await connect({
    authDir: P.auth,
    logger,
    pairing: true,
    // wait a moment so credentials and keys are flushed to disk
    onOpen: () => setTimeout(() => done(0, "\nPaired. Next: add a source, then `npm start`."), 8_000),
    onFatal: (reason) => done(1, reason),
  });
  setTimeout(() => done(3, "Pairing timed out; run `npm run pair` again."), 5 * 60_000).unref();
}

/** Short-lived connection for allowlisting; the collector must be stopped. */
async function add(type: string, value: string | undefined, name: string | undefined): Promise<void> {
  if (type === "dm") {
    const digits = (value ?? "").replace(/\D/g, "");
    await addSource(P.config, { type: "dm", id: digits, name: name || "approved sender" });
    return say("Approved sender added. Restart the collector to apply.");
  }
  if (type !== "channel" && type !== "group") throw new Error("usage: add channel <invite link> [name] | add group [name] | add dm <number> [name]");
  await requirePaired();
  const release = acquireLock(P.lock);
  const finish = async (code: number, source?: { type: SourceType; id: string; name: string }) => {
    if (source) {
      await addSource(P.config, source);
      say(`Added ${source.type} "${source.name}". Restart the collector to apply.`);
    }
    connection.stop();
    release();
    process.exit(code);
  };
  const code = discoveryCode();
  const invite = (value ?? "").match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/)?.[1];
  if (type === "channel" && !invite) {
    release();
    throw new Error("give the channel link: https://whatsapp.com/channel/…");
  }
  const connection = await connect({
    authDir: P.auth,
    logger,
    onFatal: (reason) => {
      say(reason);
      void finish(1);
    },
    onMessage: (message) => {
      const id = type === "group" ? matchDiscoveryMessage(message, code) : undefined;
      if (id) void finish(0, { type: "group", id, name: value || "group" });
    },
    onOpen: (sock) => {
      if (type === "group") return say(`\nSend this text in the group FROM THE LINKED ACCOUNT:\n\n    ${code}\n`);
      sock
        .newsletterMetadata("invite", invite!)
        .then((meta) => {
          if (!meta?.id) throw new Error("channel not found");
          const raw = meta as unknown as { name?: string; thread_metadata?: { name?: { text?: string } } };
          return finish(0, { type: "channel", id: meta.id, name: name || raw.thread_metadata?.name?.text || raw.name || "channel" });
        })
        .catch((error: unknown) => {
          say("Could not resolve the channel: " + (error instanceof Error ? error.message : "unknown error"));
          void finish(1);
        });
    },
  });
  setTimeout(() => {
    say("Timed out.");
    void finish(3);
  }, 10 * 60_000);
}

async function start(): Promise<void> {
  await requirePaired();
  const running = alivePid(P.lock);
  if (running) return say(`Already running (pid ${running}).`);
  if (existsSync(P.logs) && statSync(P.logs).size > 5 * 1024 * 1024) renameSync(P.logs, P.logs + ".1");
  const fd = openSync(P.logs, "a", 0o600);
  const child = spawn(process.execPath, [...NODE_FLAGS, SELF, "run"], { detached: true, stdio: ["ignore", fd, fd] });
  child.unref();
  closeSync(fd);
  say(`Collector started (pid ${child.pid}). Check: npm run status`);
}

function stop(): void {
  const pid = alivePid(P.lock);
  if (!pid) return say("Not running.");
  process.kill(pid, "SIGTERM");
  say(`Stopping pid ${pid}.`);
}

function status(): void {
  const pid = alivePid(P.lock);
  const last = existsSync(P.status) ? (JSON.parse(readFileSync(P.status, "utf8")) as Record<string, unknown>) : {};
  say(`process: ${pid ? "running (pid " + pid + ")" : "stopped"}`);
  say(`last state: ${String(last.state ?? "never started")} at ${String(last.updated_at ?? "-")}`);
  if (last.channelError) say(`channel: ${String(last.channelError)}`);
  if (pid) say(execFileSync("ps", ["-o", "rss=,%cpu=", "-p", String(pid)]).toString().trim().replace(/^(\d+)\s+(.*)$/, (_m, kb, cpu) => `memory: ${Math.round(Number(kb) / 1024)} MB, cpu: ${String(cpu).trim()}%`));
  const config = loadConfig(P.config);
  say(`sources: ${config.sources.map((s) => `${s.type}:${s.name}`).join(", ") || "none"}`);
  if (existsSync(P.db)) {
    const store = new Store(P.db);
    say(`messages: ${store.count()}`);
    for (const row of store.summary()) say(`  ${row.source_type} ${row.source_name} via ${row.via}: ${row.n} (media stored: ${row.media_stored ?? 0})`);
    store.close();
  }
  say(`data: ${P.home}`);
}

const PLIST = path.join(os.homedir(), "Library", "LaunchAgents", "com.apex.whatsapp-collector.plist");

function agent(install: boolean): void {
  const domain = `gui/${process.getuid!()}`;
  try {
    execFileSync("launchctl", ["bootout", domain, PLIST], { stdio: "ignore" });
  } catch {
    /* not loaded */
  }
  if (!install) {
    rmSync(PLIST, { force: true });
    return say("LaunchAgent removed.");
  }
  const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const args = [process.execPath, ...NODE_FLAGS, SELF, "run"].map((a) => `<string>${xml(a)}</string>`).join("");
  mkdirSync(path.dirname(PLIST), { recursive: true });
  writeFileSync(
    PLIST,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.apex.whatsapp-collector</string>
<key>ProgramArguments</key><array>${args}</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>60</integer>
<key>StandardOutPath</key><string>${xml(P.logs)}</string>
<key>StandardErrorPath</key><string>${xml(P.logs)}</string>
</dict></plist>
`,
  );
  execFileSync("launchctl", ["bootstrap", domain, PLIST]);
  say("LaunchAgent installed: the collector starts at login.");
}

async function main(): Promise<void> {
  process.umask(0o077);
  await prepare();
  const [command = "status", a, b, c] = process.argv.slice(2);
  if (command === "run") return run();
  if (command === "pair") return pair();
  if (command === "add") return add(a ?? "", b, c);
  if (command === "start") return start();
  if (command === "stop") return stop();
  if (command === "status") return status();
  if (command === "export") {
    const store = new Store(P.db);
    const out = await store.export(P.exports);
    store.close();
    return say(`Exported ${out.count} message(s):\n  ${out.json}\n  ${out.jsonl}`);
  }
  if (command === "logs") return say(existsSync(P.logs) ? readFileSync(P.logs, "utf8").split("\n").slice(-40).join("\n") : "no logs yet");
  if (command === "install-agent") return agent(true);
  if (command === "uninstall-agent") return agent(false);
  throw new Error("commands: pair | add | start | stop | status | logs | export | run | install-agent | uninstall-agent");
}

main().catch((error: unknown) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exit(1);
});
