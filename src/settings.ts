import type { AiConfig } from "./ai.js";
import type { Db } from "./db.js";
import type { Vault } from "./secrets.js";

export interface Settings {
  emergencyStop: boolean;
  manualApproval: boolean;
  autoPublish: boolean;
  minIntervalSeconds: number;
  maxPerHour: number;
  maxPerDay: number;
  maxMediaMB: number;
  channelPollMinutes: number;
  aiProvider: AiConfig["provider"];
  aiModel: string;
  aiBaseUrl: string;
  templateAr: string;
  templateEn: string;
  zeroCost: boolean;
  autoPrepare: boolean;
  brandVoice: string;
  cfAccountId: string;
  cfTextModel: string;
}

export const DEFAULTS: Settings = {
  // nothing can be published until the administrator releases the stop
  emergencyStop: true,
  zeroCost: true,
  autoPrepare: false,
  brandVoice: "Egyptian Arabic for students and youth. Warm, funny, confident. Open with a hook (often يا جيكس), mix Arabic with English terms naturally, a few emojis, explain why the opportunity matters, then the facts, the deadline, the official link, and sign: APEX | Your Potential. Our Mission.",
  cfAccountId: "",
  cfTextModel: "@cf/google/gemma-4-26b-a4b-it",
  manualApproval: true,
  autoPublish: false,
  minIntervalSeconds: 45,
  maxPerHour: 15,
  maxPerDay: 60,
  maxMediaMB: 16,
  channelPollMinutes: 5,
  aiProvider: "none",
  aiModel: "claude-opus-5-6",
  aiBaseUrl: "http://127.0.0.1:11434/v1",
  templateAr: "✨ *{title}*\n\n🏛 الجهة: {organization}\n📂 النوع: {category}\n💰 التمويل: {funding}\n👤 السن: {ages}\n🌍 الدول: {countries}\n✅ الشروط: {eligibility}\n💳 الرسوم: {fees}\n⏰ آخر موعد: {deadline}\n\n🔗 التقديم: {link}\n\n— APEX Discover",
  templateEn: "✨ *{title}*\n\n🏛 Organization: {organization}\n📂 Type: {category}\n💰 Funding: {funding}\n👤 Ages: {ages}\n🌍 Countries: {countries}\n✅ Eligibility: {eligibility}\n💳 Fees: {fees}\n⏰ Deadline: {deadline}\n\n🔗 Apply: {link}\n\n— APEX Discover",
};

const BOUNDS: Partial<Record<keyof Settings, [number, number]>> = {
  minIntervalSeconds: [15, 3600], maxPerHour: [1, 60], maxPerDay: [1, 300], maxMediaMB: [1, 50], channelPollMinutes: [2, 120],
};

export const getSettings = (db: Db): Settings => ({ ...DEFAULTS, ...db.setting<Partial<Settings>>("settings", {}) });

export function updateSettings(db: Db, patch: Record<string, unknown>): Settings {
  const next = getSettings(db) as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULTS) || typeof value !== typeof DEFAULTS[key as keyof Settings]) throw new Error(`invalid setting: ${key}`);
    const bounds = BOUNDS[key as keyof Settings];
    next[key] = bounds ? Math.min(bounds[1], Math.max(bounds[0], Math.round(value as number))) : value;
  }
  if (!["none", "anthropic", "openai", "cloudflare"].includes(next.aiProvider as string)) throw new Error("invalid AI provider");
  if (next.zeroCost && (next.aiProvider === "anthropic" || (next.aiProvider === "openai" && !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(next.aiBaseUrl))))) {
    throw new Error("Zero-cost mode allows only rules, Cloudflare's free plan or a model on this server");
  }
  db.setSetting("settings", next);
  return next as unknown as Settings;
}

export function getAiKey(db: Db, vault: Vault): string {
  const sealed = db.setting<string>("aiKey", "");
  return sealed ? vault.open(Buffer.from(sealed, "base64")) : "";
}

export function getSecret(db: Db, vault: Vault, name: string): string {
  const sealed = db.setting<string>(name, "");
  return sealed ? vault.open(Buffer.from(sealed, "base64")) : "";
}
export const setSecret = (db: Db, vault: Vault, name: string, value: string): void => db.setSetting(name, value ? vault.seal(value).toString("base64") : "");

export const setAiKey = (db: Db, vault: Vault, key: string): void => db.setSetting("aiKey", key ? vault.seal(key).toString("base64") : "");
