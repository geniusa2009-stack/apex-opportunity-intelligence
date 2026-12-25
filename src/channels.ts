/**
 * Channels do not behave like groups: live posts are pushed only while a
 * "live updates" subscription is active, so it is renewed, and recent posts
 * are also fetched on connect and periodically. Both calls are read-only.
 */
import type { WAMessageLike } from "./normalize.js";

interface Node {
  tag: string;
  attrs: Record<string, string>;
  content?: unknown;
}

/**
 * Read-only query for a channel's recent posts, in the form whatsmeow uses.
 * Baileys 7.3.0 newsletterFetchMessages addresses the channel itself and was
 * never answered in live testing.
 */
export function recentPostsQuery(jid: string, count: number, id: string) {
  return {
    tag: "iq",
    attrs: { id, type: "get", xmlns: "newsletter", to: "s.whatsapp.net" },
    content: [{ tag: "messages", attrs: { type: "jid", jid, count: String(count) } }],
  };
}

/** Walk a newsletter `message_updates` reply and return raw posts. */
export function postsFromReply(reply: unknown, jid: string, decode: (bytes: Buffer) => Record<string, unknown>): WAMessageLike[] {
  const out: WAMessageLike[] = [];
  const walk = (node: Node): void => {
    if (!Array.isArray(node.content)) return;
    const children = node.content as Node[];
    const plain = children.find((c) => c.tag === "plaintext");
    if (node.tag === "message" && plain?.content) {
      const id = node.attrs.server_id || node.attrs.message_id || node.attrs.id;
      try {
        out.push({
          key: { remoteJid: jid, id, server_id: node.attrs.server_id ?? null, fromMe: false },
          message: decode(Buffer.from(plain.content as Uint8Array)),
          messageTimestamp: Number(node.attrs.t),
        });
      } catch {
        /* one undecodable post must not drop the rest */
      }
      return;
    }
    children.forEach(walk);
  };
  if (reply && typeof reply === "object") walk(reply as Node);
  return out;
}
