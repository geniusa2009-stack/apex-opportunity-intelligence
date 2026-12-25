/** Local state lives outside the source tree (default ~/.apex-whatsapp-collector). */
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { writeFileAtomic } from "./fsutil.js";

export type SourceType = "channel" | "group" | "dm";

export interface Source {
  type: SourceType;
  /** channel: …@newsletter, group: …@g.us, dm: phone digits (with country code) */
  id: string;
  name: string;
}

export interface Config {
  sources: Source[];
  maxMediaBytes: number;
  channelPollMinutes: number;
}

export interface Paths {
  home: string;
  auth: string;
  db: string;
  media: string;
  exports: string;
  logs: string;
  config: string;
  status: string;
  lock: string;
}

export function paths(home = process.env.APEX_COLLECTOR_HOME || path.join(os.homedir(), ".apex-whatsapp-collector")): Paths {
  const at = (...p: string[]) => path.join(home, ...p);
  return {
    home,
    auth: at("auth"),
    db: at("data", "collector.db"),
    media: at("media"),
    exports: at("exports"),
    logs: at("logs", "collector.log"),
    config: at("config.json"),
    status: at("status.json"),
    lock: at("collector.pid"),
  };
}

const ID_RE: Record<SourceType, RegExp> = {
  channel: /^\d+@newsletter$/,
  group: /^\d+(-\d+)?@g\.us$/,
  dm: /^\d{8,15}$/,
};

export function validSource(s: Source): boolean {
  return Boolean(s && ID_RE[s.type]?.test(s.id) && typeof s.name === "string");
}

export function loadConfig(file: string): Config {
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<Config> & { maxMediaMB?: number }) : {};
  const sources = raw.sources ?? [];
  const bad = sources.filter((s) => !validSource(s)).length;
  if (bad) throw new Error(`${file}: ${bad} invalid source(s)`);
  const mb = Math.min(100, Math.max(1, Number(raw.maxMediaMB) || 16));
  return { sources, maxMediaBytes: mb * 1024 * 1024, channelPollMinutes: Math.max(2, Number(raw.channelPollMinutes) || 5) };
}

export async function addSource(file: string, source: Source): Promise<void> {
  if (!validSource(source)) throw new Error(`invalid ${source.type} id`);
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : { maxMediaMB: 16 };
  const sources = ((raw.sources as Source[] | undefined) ?? []).filter((s) => !(s.type === source.type && s.id === source.id));
  sources.push(source);
  await writeFileAtomic(file, JSON.stringify({ ...raw, sources }, null, 2) + "\n");
}
