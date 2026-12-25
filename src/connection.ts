/**
 * One receive-only Baileys connection with bounded exponential backoff.
 * Reused from apex-whatsapp-bridge. It never sends, reacts, marks as read,
 * joins or changes settings (enforced by test/forbidden-api.test.ts).
 */
import type { WASocket } from "baileys";
import qrcode from "qrcode-terminal";

import { baileysLogger, type Logger } from "./logger.js";
import type { WAMessageLike } from "./normalize.js";

export interface ConnectionOptions {
  authDir: string;
  logger: Logger;
  /** show a QR when the session is not registered */
  pairing?: boolean;
  onMessage?: (message: WAMessageLike) => void;
  onOpen?: (sock: WASocket) => void;
  onClose?: (code: number | undefined) => void;
  /** a condition that must not be retried */
  onFatal: (reason: string) => void;
}

/** Status codes where reconnecting is wrong or would look like evasion. */
export const FATAL: Record<number, string> = {
  401: "logged_out: the session was removed or expired; pair again",
  403: "account_restricted: WhatsApp refused this account; do not retry",
  405: "client_rejected: WhatsApp refused this client version; update Baileys",
  411: "multidevice_mismatch: pair again",
  440: "connection_replaced: another process is using this session",
};

export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const exp = Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 10));
  return Math.round(exp / 2 + random() * (exp / 2));
}

export async function isPaired(authDir: string): Promise<boolean> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  try {
    const creds = JSON.parse(await readFile(join(authDir, "creds.json"), "utf8")) as { registered?: boolean; me?: unknown };
    return Boolean(creds.registered || creds.me);
  } catch {
    return false;
  }
}

export async function connect(options: ConnectionOptions): Promise<{ stop(): void }> {
  const { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = await import("baileys");
  const { state, saveCreds } = await useMultiFileAuthState(options.authDir);
  let version: [number, number, number] | undefined;
  try {
    const latest = await Promise.race([
      fetchLatestBaileysVersion(),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5_000).unref()),
    ]);
    version = latest?.version;
  } catch {
    version = undefined;
  }

  let attempt = 0;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let socket: WASocket | undefined;
  let opened: NodeJS.Timeout | undefined;

  const open = (): void => {
    if (stopped) return;
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: state,
      browser: Browsers.macOS("Desktop"),
      logger: baileysLogger(),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      generateHighQualityLinkPreview: false,
      getMessage: async () => undefined,
    });
    socket = sock;

    sock.ev.on("creds.update", () => {
      saveCreds().catch((error: unknown) => options.logger.error("creds_save_failed", { error }));
    });
    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify" && type !== "append") return;
      for (const message of messages) options.onMessage?.(message as unknown as WAMessageLike);
    });
    sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        if (!options.pairing) return stop(), options.onFatal("pairing_required: run `npm run pair`");
        process.stdout.write("\nScan with WhatsApp > Linked devices > Link a device:\n");
        qrcode.generate(qr, { small: true }, (out) => process.stdout.write(out + "\n"));
      }
      if (connection === "open") {
        // reset the backoff only after the link proved stable
        opened = setTimeout(() => (attempt = 0), 30_000);
        options.logger.info("connected");
        options.onOpen?.(sock);
      }
      if (connection === "close") {
        clearTimeout(opened);
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        options.logger.warn("disconnected", { code });
        options.onClose?.(code);
        sock.ev.removeAllListeners("messages.upsert");
        if (stopped) return;
        const fatal = code === undefined ? undefined : FATAL[code];
        if (fatal) return stop(), options.onFatal(fatal);
        const delay = code === DisconnectReason.restartRequired ? 500 : reconnectDelayMs(attempt++);
        options.logger.info("reconnecting", { in_ms: delay });
        timer = setTimeout(open, delay);
      }
    });
  };

  function stop(): void {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(opened);
    try {
      socket?.end(undefined); // closes the link; does not unlink the device
    } catch {
      /* already closed */
    }
  }

  open();
  return { stop };
}
