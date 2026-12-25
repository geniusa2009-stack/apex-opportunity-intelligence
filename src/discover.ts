/**
 * Group-id discovery without listing groups or members.
 *
 * The operator sends a one-time code (e.g. "apex-discover-7KQ2M9") into the
 * group FROM THE LINKED PHONE. Only a message that (a) was sent by the
 * connected account itself, (b) is in a group and (c) is exactly that code is
 * matched; its group id is printed to the terminal. Nothing else is read,
 * printed, logged or stored, and nothing is sent.
 */
import { randomBytes } from "node:crypto";

import { textOf, unwrapContent, type WAMessageLike } from "./normalize.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function discoveryCode(): string {
  const bytes = randomBytes(6);
  let code = "";
  for (const byte of bytes) code += ALPHABET[byte % ALPHABET.length];
  return `apex-discover-${code}`;
}

/** The group id when `msg` is the operator's own discovery message, else undefined. */
export function matchDiscoveryMessage(msg: WAMessageLike | null | undefined, code: string): string | undefined {
  const key = msg?.key;
  const groupId = key?.remoteJid ?? "";
  if (!key?.fromMe || !groupId.endsWith("@g.us")) return undefined;
  return textOf(unwrapContent(msg?.message)).text.trim() === code ? groupId : undefined;
}
