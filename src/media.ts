/** Size-limited download of image/document attachments of allowlisted messages. */
import { createHash } from "node:crypto";
import path from "node:path";

import { ensurePrivateDir, writeFileAtomic } from "./fsutil.js";
import type { MediaDescriptor } from "./normalize.js";

export class TooLargeError extends Error {}

const EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
};

export async function readLimited(stream: AsyncIterable<Uint8Array>, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > max) throw new TooLargeError("media exceeds the size limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function openStream(d: MediaDescriptor, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>> {
  if (d.mediaKey) {
    const { downloadContentFromMessage } = await import("baileys");
    return downloadContentFromMessage(
      { mediaKey: Buffer.from(d.mediaKey, "base64"), directPath: d.directPath ?? undefined, url: d.url ?? undefined },
      d.kind,
      { options: { signal } },
    );
  }
  // channel media is not end-to-end encrypted: plain HTTPS from WhatsApp's media host only
  const url = d.directPath?.startsWith("/") && !d.directPath.startsWith("//") ? new URL(d.directPath, "https://mmg.whatsapp.net") : new URL(d.url ?? "");
  if (url.protocol !== "https:" || !url.hostname.endsWith(".whatsapp.net")) throw new Error("untrusted media host");
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok || !response.body) throw new Error(`media HTTP ${response.status}`);
  return response.body as unknown as AsyncIterable<Uint8Array>;
}

/** Returns the stored file path; the name is the content hash. */
export async function downloadMedia(d: MediaDescriptor, dir: string, maxBytes: number): Promise<string> {
  if (d.size !== null && d.size > maxBytes) throw new TooLargeError("declared size exceeds the limit");
  const data = await readLimited(await openStream(d, AbortSignal.timeout(60_000)), maxBytes);
  const digest = createHash("sha256").update(data).digest();
  if (d.sha256 && digest.toString("base64") !== d.sha256) throw new Error("media hash mismatch");
  await ensurePrivateDir(dir);
  const file = path.join(dir, digest.toString("hex") + (EXT[d.mimeType ?? ""] ?? ".bin"));
  await writeFileAtomic(file, data);
  return file;
}
