/** Ties the allowlist filter, the store and the media downloader together. */
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { downloadMedia, TooLargeError } from "./media.js";
import { normalizeMessage, type WAMessageLike } from "./normalize.js";
import type { Store } from "./store.js";

export interface Counters {
  inserted: number;
  edited: number;
  revoked: number;
  duplicate: number;
  ignored: number;
  errors: number;
}

export function createCollector(config: Config, store: Store, mediaDir: string, logger: Logger) {
  const counters: Counters = { inserted: 0, edited: 0, revoked: 0, duplicate: 0, ignored: 0, errors: 0 };
  let media: Promise<void> = Promise.resolve();

  const drain = async (): Promise<void> => {
    for (const job of store.pendingMedia()) {
      try {
        const file = await downloadMedia(job.descriptor, mediaDir, config.maxMediaBytes);
        store.mediaDone(job.source_id, job.message_id, "stored", file);
        logger.info("media_stored");
      } catch (error) {
        if (error instanceof TooLargeError) store.mediaDone(job.source_id, job.message_id, "too_large", null);
        else store.mediaFailed(job.source_id, job.message_id);
        logger.warn("media_not_stored", { error });
      }
    }
  };
  const retryMedia = (): Promise<void> => (media = media.then(drain).catch((error: unknown) => logger.error("media_queue", { error })));

  const handle = (message: WAMessageLike, via: "live" | "fetch" = "live"): void => {
    try {
      const result = normalizeMessage(message, config.sources);
      if (!result.ok) {
        counters.ignored++;
        return;
      }
      const outcome = store.save(result.value, via);
      counters[outcome]++;
      if (outcome !== "duplicate") logger.info("collected", { outcome, via, type: result.value.source.type });
      if (outcome === "inserted" && result.value.media) void retryMedia();
    } catch (error) {
      counters.errors++;
      logger.error("handler_failed", { error });
    }
  };

  return { handle, retryMedia, counters };
}
