/**
 * Baileys message -> collected record. The allowlist is checked BEFORE any
 * content is read. Text is preserved exactly; sender identity is not stored.
 */
export type SourceType = "channel" | "group" | "dm";

export interface Source {
  type: SourceType;
  /** channel: …@newsletter, group: …@g.us, dm: phone digits */
  id: string;
  name: string;
}

type LongLike = number | string | bigint | { toNumber(): number } | null | undefined;

export interface WAMessageLike {
  key?: {
    remoteJid?: string | null;
    remoteJidAlt?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    server_id?: string | null;
  } | null;
  message?: Record<string, unknown> | null;
  messageTimestamp?: LongLike;
}

export interface MediaDescriptor {
  kind: "image" | "document";
  mimeType: string | null;
  fileName: string | null;
  size: number | null;
  sha256: string | null;
  mediaKey: string | null;
  directPath: string | null;
  url: string | null;
}

export interface Collected {
  op: "new" | "edit" | "revoke";
  source: Source;
  messageId: string;
  /** unix seconds */
  timestamp: number;
  text: string;
  urls: string[];
  media: MediaDescriptor | null;
  otherMedia: "video" | "audio" | null;
}

export type Result = { ok: true; value: Collected } | { ok: false; reason: "not_allowlisted" | "from_self" | "malformed" | "unsupported" };

const WRAPPERS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "documentWithCaptionMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "editedMessage",
  "associatedChildMessage",
] as const;

function obj(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** protobuf bytes arrive as Uint8Array (live) or base64 string (toJSON). */
function b64(value: unknown): string | null {
  return value instanceof Uint8Array ? Buffer.from(value).toString("base64") : str(value);
}

export function toNumber(value: unknown): number | undefined {
  if (typeof value === "object" && value !== null && "toNumber" in value) return (value as { toNumber(): number }).toNumber();
  if (value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function unwrapContent(content: Record<string, unknown> | null | undefined): Record<string, unknown> | undefined {
  let current = content ?? undefined;
  for (let i = 0; i < 5 && current; i++) {
    let inner: Record<string, unknown> | undefined;
    for (const wrapper of WRAPPERS) {
      inner = obj(obj(current[wrapper])?.message);
      if (inner) break;
    }
    if (!inner) break;
    current = inner;
  }
  return current;
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`{}|\\^]+/gi;
const TRAILING = /[).,!?;:،؛'"\]}>…*_~]+$/u;

export function extractUrls(...texts: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    for (const match of (text ?? "").matchAll(URL_RE)) out.add(match[0].replace(TRAILING, ""));
  }
  return [...out].slice(0, 50);
}

export function textOf(content: Record<string, unknown> | undefined): { text: string; urls: string[] } {
  const ext = obj(content?.extendedTextMessage);
  const media = obj(content?.imageMessage) ?? obj(content?.documentMessage) ?? obj(content?.videoMessage);
  const text = str(content?.conversation) ?? str(ext?.text) ?? str(media?.caption) ?? "";
  return { text, urls: extractUrls(text, str(ext?.matchedText)) };
}

function mediaOf(content: Record<string, unknown>): MediaDescriptor | null {
  for (const kind of ["image", "document"] as const) {
    const m = obj(content[`${kind}Message`]);
    if (!m) continue;
    return {
      kind,
      mimeType: str(m.mimetype),
      fileName: str(m.fileName),
      size: toNumber(m.fileLength) ?? null,
      sha256: b64(m.fileSha256),
      mediaKey: b64(m.mediaKey),
      directPath: str(m.directPath),
      url: str(m.url),
    };
  }
  return null;
}

/** The allowlisted source a chat belongs to, or undefined. */
export function matchSource(key: WAMessageLike["key"], sources: readonly Source[]): Source | undefined {
  const jid = key?.remoteJid ?? "";
  if (jid.endsWith("@newsletter")) return sources.find((s) => s.type === "channel" && s.id === jid);
  if (jid.endsWith("@g.us")) return sources.find((s) => s.type === "group" && s.id === jid);
  // direct chats may be LID-addressed; the phone number is then in remoteJidAlt
  for (const candidate of [jid, key?.remoteJidAlt ?? ""]) {
    const match = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(candidate);
    const source = match && sources.find((s) => s.type === "dm" && s.id === match[1]);
    if (source) return source;
  }
  return undefined;
}

export function normalizeMessage(msg: WAMessageLike | null | undefined, sources: readonly Source[]): Result {
  const key = msg?.key;
  const source = matchSource(key, sources);
  if (!msg || !key || !source) return { ok: false, reason: "not_allowlisted" };
  // Own channel posts are content (the APEX channel); own chat messages are not.
  if (key.fromMe && source.type !== "channel") return { ok: false, reason: "from_self" };
  let messageId = (source.type === "channel" && key.server_id) || key.id || "";
  if (!messageId) return { ok: false, reason: "malformed" };

  let content = unwrapContent(msg.message);
  let op: Collected["op"] = "new";
  let timestamp = toNumber(msg.messageTimestamp) || Math.floor(Date.now() / 1000);

  const protocol = obj(content?.protocolMessage);
  if (protocol) {
    const type = protocol.type;
    const target = str(obj(protocol.key)?.id);
    if (!target) return { ok: false, reason: "unsupported" };
    if (type === 0 || type === "REVOKE") op = "revoke";
    else if (type === 14 || type === "MESSAGE_EDIT") op = "edit";
    else return { ok: false, reason: "unsupported" };
    messageId = target;
    content = unwrapContent(obj(protocol.editedMessage));
    const editedMs = toNumber(protocol.timestampMs);
    if (editedMs) timestamp = Math.floor(editedMs / 1000);
  }

  const { text, urls } = textOf(content);
  const media = content && op === "new" ? mediaOf(content) : null;
  const otherMedia = content?.videoMessage ? "video" : content?.audioMessage ? "audio" : null;
  if (op !== "revoke" && !text && !media && !otherMedia) return { ok: false, reason: "unsupported" };
  return { ok: true, value: { op, source, messageId, timestamp, text, urls, media, otherMedia } };
}
