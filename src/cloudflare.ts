/** Cloudflare Workers AI. On the free plan requests fail once the daily allowance is used; nothing is billed. */
export interface Cloudflare {
  accountId: string;
  token: string;
  /** overridden in tests */
  api?: string | undefined;
}

export class QuotaError extends Error {}

export const TEXT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

/** The free allowance resets at 00:00 UTC. */
export const nextReset = (from = new Date()): string => new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 1, 0, 5)).toISOString();

export async function runModel(cf: Cloudflare, model: string, input: unknown): Promise<Record<string, unknown>> {
  if (!/^[a-f0-9]{32}$/i.test(cf.accountId) || !cf.token) throw new Error("add the Cloudflare account ID and API token in AI Studio");
  const response = await fetch(`${cf.api ?? "https://api.cloudflare.com/client/v4"}/accounts/${cf.accountId}/ai/run/${model}`, {
    method: "POST",
    headers: { authorization: `Bearer ${cf.token}`, "content-type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await response.json().catch(() => ({}))) as { success?: boolean; result?: Record<string, unknown>; errors?: Array<{ code?: number; message?: string }> };
  if (response.ok && body.success !== false && body.result) return body.result;
  const message = body.errors?.map((e) => e.message).join("; ") || `Cloudflare HTTP ${response.status}`;
  if (response.status === 429 || /neuron|allocation|quota|limit exceeded/i.test(message)) throw new QuotaError(message.slice(0, 200));
  throw new Error(message.slice(0, 200));
}

export async function chat(cf: Cloudflare, model: string, system: string, user: string): Promise<string> {
  const result = await runModel(cf, model, { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 2500 });
  const choices = result.choices as Array<{ message?: { content?: string } }> | undefined;
  const reply = result.response ?? choices?.[0]?.message?.content ?? "";
  return typeof reply === "string" ? reply : JSON.stringify(reply);
}
