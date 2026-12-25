/** Optional macOS LaunchAgent. Nothing here runs unless `autostart enable` is typed. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const LABEL = "com.apexdiscover.opportunity-intelligence";
export const plistPath = (home = os.homedir()): string => path.join(home, "Library", "LaunchAgents", `${LABEL}.plist`);

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Restarts after a crash, but not after a clean stop (exit status 0). */
export function plist(node: string, script: string, log: string, env: Record<string, string> = {}): string {
  const list = [node, "--disable-warning=ExperimentalWarning", "--max-old-space-size=384", script, "run"].map((a) => `    <string>${xml(a)}</string>`).join("\n");
  const vars = Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${list}
  </array>
${vars ? `  <key>EnvironmentVariables</key>\n  <dict>\n${vars}\n  </dict>\n` : ""}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

const domain = (): string => `gui/${process.getuid!()}`;
const launchctl = (...args: string[]): string => execFileSync("launchctl", args, { stdio: ["ignore", "pipe", "pipe"] }).toString();

export const installed = (): boolean => existsSync(plistPath());

export function loaded(): boolean {
  try {
    launchctl("print", `${domain()}/${LABEL}`);
    return true;
  } catch {
    return false;
  }
}

export function enable(content: string): void {
  mkdirSync(path.dirname(plistPath()), { recursive: true });
  writeFileSync(plistPath(), content, { mode: 0o644 });
  if (loaded()) launchctl("bootout", `${domain()}/${LABEL}`);
  launchctl("bootstrap", domain(), plistPath());
}

/** Removes only the file this command created. */
export function disable(): void {
  if (loaded()) launchctl("bootout", `${domain()}/${LABEL}`);
  rmSync(plistPath(), { force: true });
}

export const kickstart = (): void => void launchctl("kickstart", `${domain()}/${LABEL}`);
