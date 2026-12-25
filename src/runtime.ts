/** Single-instance lock and process state. */
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";

export function alivePid(lockFile: string): number | undefined {
  try {
    const pid = Number(readFileSync(lockFile, "utf8"));
    if (!pid) return undefined;
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
}

export function acquireLock(lockFile: string): () => void {
  const other = alivePid(lockFile);
  if (other && other !== process.pid) throw new Error(`collector already running (pid ${other}); run \`npm run stop\` first`);
  rmSync(lockFile, { force: true });
  const fd = openSync(lockFile, "wx", 0o600);
  writeSync(fd, String(process.pid));
  closeSync(fd);
  return () => rmSync(lockFile, { force: true });
}
