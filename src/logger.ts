/**
 * Structured JSON-lines logger with mandatory redaction.
 *
 * Logs NEVER contain message text, captions, phone numbers, participant or
 * group JIDs (old group JIDs embed the creator's phone number), secrets or
 * auth material. Callers pass short event names and counters; everything
 * passes through `redact()` anyway (defense in depth).
 */
import { createHash } from "node:crypto";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Field names whose values are dropped entirely. */
const BLOCKED_KEYS = new Set([
  "text", "body", "caption", "message", "content", "conversation", "secret", "apex_bridge_secret", "token",
  "password", "auth", "creds", "key", "keys", "participant", "participantalt", "sender", "pushname",
  "phone", "jid", "remotejid", "remotejidalt", "number", "notify", "name", "urls", "url",
]);
const PHONE_LIKE = /\+?\d[\d\s().-]{6,}\d/g; // 8+ digit runs (phones, numeric JIDs)
const JID_LIKE = /[\w.+-]+@(s\.whatsapp\.net|g\.us|lid|broadcast|newsletter|c\.us)/gi;

const secrets = new Set<string>();

/** Register a secret value; it is scrubbed from every log line. */
export function registerSecret(value: string | undefined | null): void {
  if (value && value.length >= 6) secrets.add(value);
}

/** Stable, non-reversible short reference for a group (for correlating logs). */
export function groupRef(groupId: string): string {
  return "g_" + createHash("sha256").update(groupId).digest("hex").slice(0, 10);
}

function scrubString(value: string): string {
  let out = value;
  for (const secret of secrets) out = out.split(secret).join("[REDACTED]");
  out = out.replace(JID_LIKE, "[JID]");
  out = out.replace(PHONE_LIKE, "[NUM]");
  return out.length > 300 ? out.slice(0, 300) + "…" : out;
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[…]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return scrubString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) return { error: value.name, message: scrubString(value.message) };
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (BLOCKED_KEYS.has(k.toLowerCase())) continue;
      out[k] = redact(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function createLogger(level: LogLevel = "info", sink: (line: string) => void = (l) => process.stdout.write(l + "\n")): Logger {
  const min = ORDER[level] ?? ORDER.info;
  const emit = (lvl: LogLevel, event: string, fields?: LogFields): void => {
    if (ORDER[lvl] < min) return;
    const record = {
      ts: new Date().toISOString(),
      level: lvl,
      event: scrubString(event),
      ...(redact(fields ?? {}) as Record<string, unknown>),
    };
    try {
      sink(JSON.stringify(record));
    } catch {
      /* logging must never throw */
    }
  };
  return {
    debug: (e, f) => emit("debug", e, f),
    info: (e, f) => emit("info", e, f),
    warn: (e, f) => emit("warn", e, f),
    error: (e, f) => emit("error", e, f),
  };
}

/** Minimal pino-compatible logger for Baileys. */
export interface BaileysLoggerLike {
  level: string;
  child: (obj: Record<string, unknown>) => BaileysLoggerLike;
  trace: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

/** Baileys wants a pino-like logger; it is kept silent (its debug output can
 * include JIDs and message structures). Only error counts are surfaced. */
export function baileysLogger(onError: () => void = () => {}): BaileysLoggerLike {
  const logger: BaileysLoggerLike = {
    level: "silent",
    child: () => logger,
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => onError(),
  };
  return logger;
}
