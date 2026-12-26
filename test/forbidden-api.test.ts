/** Outbound calls exist in one place only, and account-changing APIs nowhere. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const NEVER = [
  "relayMessage", "sendReceipt", "readMessages", "sendPresenceUpdate", "presenceSubscribe", "groupParticipantsUpdate",
  "groupUpdate", "groupSettingUpdate", "groupCreate", "groupLeave", "groupAcceptInvite", "newsletterFollow", "newsletterReact",
  "newsletterUpdate", "newsletterCreate", "chatModify", "updateProfile", "requestPairingCode", "puppeteer", "selenium",
];
const source = () => readdirSync(path.resolve("src"), { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".ts"))
  .map((name) => [name, readFileSync(path.resolve("src", name), "utf8")] as const);

describe("outbound boundary", () => {
  it("never joins, reacts, marks as read or changes account settings", () => {
    for (const [name, code] of source()) for (const api of NEVER) assert.ok(!code.includes(api), `${name} uses ${api}`);
  });
  it("sends from provider.ts only, and only the publisher asks it to", () => {
    for (const [name, code] of source()) {
      if (name !== "provider.ts") assert.ok(!code.includes("sendMessage"), name);
      if (name !== "publisher.ts") assert.ok(!/provider\.send\(/.test(code), name);
    }
  });
});
