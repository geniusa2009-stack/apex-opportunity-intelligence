/**
 * AES-256-GCM for WhatsApp session state and API keys. The master key is kept
 * in the macOS Keychain; elsewhere (and in tests) in a 0600 file.
 */
import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const SERVICE = "apex-opportunity-intelligence";

export interface Vault {
  seal(plain: string): Buffer;
  open(sealed: Uint8Array): string;
  storage: "keychain" | "file";
}

function keychainKey(account: string): string | undefined {
  try {
    return execFileSync("security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"], { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return undefined;
  }
}

function loadKey(keyFile: string): { key: Buffer; storage: Vault["storage"] } {
  if (existsSync(keyFile)) return { key: Buffer.from(readFileSync(keyFile, "utf8"), "hex"), storage: "file" };
  const account = createHash("sha256").update(keyFile).digest("hex").slice(0, 16);
  if (process.platform === "darwin" && !process.env.APEX_KEY_FILE) {
    let hex = keychainKey(account);
    if (!hex) {
      const created = randomBytes(32).toString("hex");
      try {
        // -i keeps the key off the process argument list
        execFileSync("security", ["-i"], { input: `add-generic-password -s ${SERVICE} -a ${account} -w ${created}\n`, stdio: ["pipe", "ignore", "ignore"] });
      } catch {
        /* falls back to the key file below */
      }
      hex = keychainKey(account);
    }
    if (hex) return { key: Buffer.from(hex, "hex"), storage: "keychain" };
  }
  const key = randomBytes(32);
  writeFileSync(keyFile, key.toString("hex"), { mode: 0o600, flag: "wx" });
  return { key, storage: "file" };
}

export function openVault(keyFile: string): Vault {
  const { key, storage } = loadKey(keyFile);
  return {
    storage,
    seal(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    open(sealed) {
      const data = Buffer.from(sealed);
      const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
    },
  };
}
