/**
 * WhatsApp provider boundary. Everything protocol specific is here, so another
 * provider (e.g. an official API where it covers the need) can replace it.
 * `send` is the only outbound operation and is refused for collect-only accounts.
 */
import type { WASocket } from "baileys";

import { postsFromReply, recentPostsQuery } from "./channels.js";
import { FATAL, reconnectDelayMs } from "./connection.js";
import type { Db } from "./db.js";
import { baileysLogger } from "./logger.js";
import type { WAMessageLike } from "./normalize.js";
import type { Vault } from "./secrets.js";

export interface ProviderEvents {
  qr(code: string): void;
  open(identity: { phone: string; name: string }): void;
  close(code: number | undefined, fatal: string | undefined): void;
  message(message: WAMessageLike, via: "live" | "fetch"): void;
  contacts(list: Array<{ jid: string; name: string }>): void;
}

export interface Chat {
  id: string;
  name: string;
}

export interface Outgoing {
  text: string;
  image?: Buffer | undefined;
}

export interface Provider {
  start(): Promise<void>;
  stop(): void;
  /** unlink this device from the phone */
  logout(): Promise<void>;
  listGroups(): Promise<Chat[]>;
  resolveChannel(invite: string): Promise<Chat>;
  /** which group an invite link points to; looking it up does not join */
  groupByInvite(code: string): Promise<Chat>;
  checkNumber(phone: string): Promise<boolean>;
  recentChannelPosts(jid: string, count: number): Promise<number>;
  watchChannel(jid: string): Promise<number>;
  /** ask the phone for messages older than one already collected; they arrive later, if at all */
  requestHistory(jid: string, oldestId: string, oldestTimestampMs: number, count: number): Promise<void>;
  newMessageId(): string;
  send(jid: string, content: Outgoing, messageId: string): Promise<void>;
}

/** The send failed before anything left this machine; retrying is safe. */
export class NotSentError extends Error {}

export interface ProviderOptions {
  namespace: string;
  db: Db;
  vault: Vault;
  canSend: () => boolean;
  events: ProviderEvents;
}

export async function authState(db: Db, vault: Vault, ns: string) {
  const { BufferJSON, initAuthCreds, proto } = await import("baileys");
  const read = (key: string): unknown => {
    const row = db.get<{ value: Uint8Array }>("SELECT value FROM auth_state WHERE ns=? AND key=?", ns, key);
    return row ? JSON.parse(vault.open(row.value), BufferJSON.reviver) : null;
  };
  const write = (key: string, value: unknown): void => {
    if (value) {
      db.run(
        "INSERT INTO auth_state VALUES (?,?,?) ON CONFLICT(ns,key) DO UPDATE SET value=excluded.value",
        ns, key, vault.seal(JSON.stringify(value, BufferJSON.replacer)),
      );
    } else db.run("DELETE FROM auth_state WHERE ns=? AND key=?", ns, key);
  };
  const creds = (read("creds") as ReturnType<typeof initAuthCreds> | null) ?? initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async (type: string, ids: string[]) => {
          const out: Record<string, never> = {};
          for (const id of ids) {
            let value = read(`${type}-${id}`);
            if (type === "app-state-sync-key" && value) value = proto.Message.AppStateSyncKeyData.fromObject(value as object);
            out[id] = value as never;
          }
          return out;
        },
        set: async (data: Record<string, Record<string, unknown> | undefined>) => {
          db.tx(() => {
            for (const [type, entries] of Object.entries(data)) {
              for (const [id, value] of Object.entries(entries ?? {})) write(`${type}-${id}`, value);
            }
          });
        },
      },
    },
    save: () => write("creds", creds),
  };
}

export function baileysProvider(options: ProviderOptions): Provider {
  const { events } = options;
  let socket: WASocket | undefined;
  let stopped = false;
  let attempt = 0;
  let timer: NodeJS.Timeout | undefined;
  let stable: NodeJS.Timeout | undefined;

  const need = (): WASocket => {
    if (!socket) throw new NotSentError("account is not connected");
    return socket;
  };

  const connect = async (): Promise<void> => {
    if (stopped) return;
    const baileys = await import("baileys");
    const auth = await authState(options.db, options.vault, options.namespace);
    const version = await Promise.race([
      baileys.fetchLatestBaileysVersion().then((v) => v.version),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5_000).unref()),
    ]).catch(() => undefined);
    if (stopped) return;
    const sock = baileys.makeWASocket({
      ...(version ? { version } : {}),
      auth: auth.state,
      browser: baileys.Browsers.macOS("Desktop"),
      logger: baileysLogger(),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      // only answers to an explicit history request; never the bulk history download
      shouldSyncHistoryMessage: ({ syncType }) => syncType === baileys.proto.HistorySync.HistorySyncType.ON_DEMAND,
      generateHighQualityLinkPreview: false,
      getMessage: async () => undefined,
    });
    sock.ev.on("creds.update", auth.save);
    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify" && type !== "append") return;
      for (const message of messages) events.message(message as unknown as WAMessageLike, "live");
    });
    sock.ev.on("messaging-history.set", ({ messages, syncType }) => {
      if (syncType !== baileys.proto.HistorySync.HistorySyncType.ON_DEMAND) return;
      for (const message of messages) events.message(message as unknown as WAMessageLike, "fetch");
    });
    const contacts = (list: Array<{ id?: string | null; name?: string | null; notify?: string | null }>) =>
      events.contacts(list.filter((c) => c.id).map((c) => ({ jid: c.id as string, name: c.name ?? c.notify ?? "" })));
    sock.ev.on("contacts.upsert", contacts);
    sock.ev.on("chats.upsert", contacts);
    sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (qr) events.qr(qr);
      if (connection === "open") {
        socket = sock;
        stable = setTimeout(() => (attempt = 0), 30_000);
        const phone = /^(\d+)/.exec(sock.user?.id ?? "")?.[1] ?? "";
        events.open({ phone, name: sock.user?.name ?? "" });
      }
      if (connection === "close") {
        clearTimeout(stable);
        socket = undefined;
        sock.ev.removeAllListeners("messages.upsert");
        if (stopped) return;
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const fatal = code === undefined ? undefined : FATAL[code];
        events.close(code, fatal);
        if (fatal) return;
        const delay = code === baileys.DisconnectReason.restartRequired ? 500 : reconnectDelayMs(attempt++);
        timer = setTimeout(() => void connect(), delay);
      }
    });
    pending = sock;
  };
  let pending: WASocket | undefined;

  const stop = (): void => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(stable);
    try {
      pending?.end(undefined);
    } catch {
      /* already closed */
    }
    socket = undefined;
  };

  return {
    start: connect,
    stop,
    async logout() {
      await socket?.logout().catch(() => undefined);
      stop();
    },
    async listGroups() {
      const groups = await need().groupFetchAllParticipating();
      return Object.values(groups).map((g) => ({ id: g.id, name: g.subject }));
    },
    async groupByInvite(code) {
      const info = await need().groupGetInviteInfo(code);
      return { id: info.id, name: info.subject };
    },
    async resolveChannel(invite) {
      const meta = (await need().newsletterMetadata("invite", invite)) as unknown as
        | { id?: string; name?: string; thread_metadata?: { name?: { text?: string } } }
        | null;
      if (!meta?.id) throw new Error("channel not found");
      return { id: meta.id, name: meta.thread_metadata?.name?.text ?? meta.name ?? "channel" };
    },
    async checkNumber(phone) {
      const [result] = (await need().onWhatsApp(phone)) ?? [];
      return Boolean(result?.exists);
    },
    async recentChannelPosts(jid, count) {
      const sock = need();
      const { proto } = await import("baileys");
      const reply: unknown = await sock.query(recentPostsQuery(jid, count, sock.generateMessageTag()), 30_000);
      const posts = postsFromReply(reply, jid, (bytes) => proto.Message.decode(bytes) as unknown as Record<string, unknown>);
      posts.forEach((post) => events.message(post, "fetch"));
      return posts.length;
    },
    async watchChannel(jid) {
      return Number((await need().subscribeNewsletterUpdates(jid))?.duration) || 300;
    },
    async requestHistory(jid, oldestId, oldestTimestampMs, count) {
      await need().fetchMessageHistory(count, { remoteJid: jid, id: oldestId, fromMe: false }, oldestTimestampMs);
    },
    newMessageId: () => "3EB0" + Math.random().toString(16).slice(2, 10).toUpperCase() + Date.now().toString(16).toUpperCase(),
    async send(jid, content, messageId) {
      if (!options.canSend()) throw new NotSentError("this account is not allowed to publish");
      const body = content.image ? { image: content.image, caption: content.text } : { text: content.text };
      const sent = await need().sendMessage(jid, body, { messageId });
      if (!sent) throw new Error("no send result");
    },
  };
}
