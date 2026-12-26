/** SIMULATED provider for tests and demos (APEX_PROVIDER=fake). No network. */
import type { WAMessageLike } from "./normalize.js";
import { NotSentError, type Provider, type ProviderOptions } from "./provider.js";

export interface FakeHandle {
  sent: Array<{ jid: string; text: string; messageId: string; image: boolean }>;
  emit(message: WAMessageLike): void;
  drop(code?: number): void;
  failNextSend: "none" | "not_sent" | "unknown";
}

export const fakes = new Map<string, FakeHandle>();
let phone = 0;

export function fakeProvider(options: ProviderOptions): Provider {
  const { events } = options;
  let up = false;
  const number = "20100000" + String(++phone).padStart(4, "0");
  const open = () => {
    up = true;
    events.open({ phone: number, name: "Simulated account" });
  };
  const handle: FakeHandle = {
    sent: [],
    failNextSend: "none",
    emit: (message) => events.message(message, "live"),
    drop(code = 428) {
      up = false;
      events.close(code, undefined);
      setTimeout(open, 20).unref();
    },
  };
  fakes.set(options.namespace, handle);
  return {
    async start() {
      if (!options.db.get("SELECT 1 FROM auth_state WHERE ns=?", options.namespace)) {
        events.qr("SIMULATED-QR-" + options.namespace);
        setTimeout(() => {
          options.db.run("INSERT OR IGNORE INTO auth_state VALUES (?,?,?)", options.namespace, "creds", options.vault.seal("{}"));
          open();
        }, Number(process.env.APEX_FAKE_PAIR_MS ?? 50)).unref();
      } else setTimeout(open, 10).unref();
    },
    stop: () => void (up = false),
    logout: async () => void (up = false),
    listGroups: async () => [
      { id: "120000000001@g.us", name: "Simulated scholarships group" },
      { id: "120000000002@g.us", name: "Simulated publishing group" },
    ],
    groupByInvite: async (code) => ({ id: code === "OUTSIDER" ? "120000000077@g.us" : "120000000002@g.us", name: "Invited group" }),
    resolveChannel: async (invite) => ({ id: "120000000009@newsletter", name: "Simulated channel " + invite.slice(0, 4) }),
    checkNumber: async (n) => !n.endsWith("0000"),
    recentChannelPosts: async () => 0,
    watchChannel: async () => 300,
    requestHistory: async () => {},
    newMessageId: () => "FAKE" + Math.random().toString(36).slice(2, 12),
    async send(jid, content, messageId) {
      if (!options.canSend() || !up) throw new NotSentError("not connected or not allowed");
      const failure = handle.failNextSend;
      handle.failNextSend = "none";
      if (failure === "not_sent") throw new NotSentError("simulated failure");
      if (failure === "unknown") throw new Error("simulated timeout");
      handle.sent.push({ jid, text: content.text, messageId, image: Boolean(content.image) });
    },
  };
}
