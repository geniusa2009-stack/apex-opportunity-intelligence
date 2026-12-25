/** Read-only guarantee: the source never calls Baileys APIs that send, mark as
 * read, change presence, join, manage or log out. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const FORBIDDEN = [
  "sendMessage", "relayMessage", "sendReceipt", "readMessages", "sendPresenceUpdate", "presenceSubscribe",
  "groupMetadata", "groupFetchAllParticipating", "groupParticipantsUpdate", "groupUpdate", "groupSettingUpdate",
  "groupCreate", "groupLeave", "groupAcceptInvite", "newsletterFollow", "newsletterUnfollow", "newsletterReact",
  "newsletterUpdate", "newsletterCreate", "newsletterMute", "chatModify", "updateProfile", "logout", "requestPairingCode",
  "puppeteer", "whatsapp-web.js", "selenium",
];

describe("read-only", () => {
  it("source code uses no sending or account-changing API", () => {
    const dir = path.resolve("src");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const code = readFileSync(path.join(dir, name), "utf8");
      for (const api of FORBIDDEN) assert.ok(!code.includes(api), `${name} uses ${api}`);
    }
  });
  it("dependencies are minimal and pinned", () => {
    const pkg = JSON.parse(readFileSync(path.resolve("package.json"), "utf8")) as { dependencies: Record<string, string> };
    assert.deepEqual(pkg.dependencies, { baileys: "7.3.0", "qrcode-terminal": "0.12.0" });
  });
});
