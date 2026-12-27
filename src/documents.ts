/**
 * Opportunity guides built by APEX ONE's editorial engine, through an isolated copy of it
 * (APEX_ONE_HOME). Its QA results are kept and shown as they are. Nothing here publishes.
 */
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { now, type Db, type Row } from "./db.js";
import { ensurePrivateDir } from "./fsutil.js";
import type { Logger } from "./logger.js";
import type { Opportunities } from "./opportunities.js";
import { categoryLabel } from "./studio.js";

const BRIDGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tools/apex_one_bridge.py");

export interface Check {
  severity: "error" | "warning";
  message: string;
}

export interface GuideResult {
  pages: number | null;
  error?: string | null;
  findings: Array<{ severity: string; check: string; page: string | null; message: string }>;
  evaluated: string[];
  missing: string[];
  pdf?: string;
}

export type Runner = (request: unknown) => Promise<GuideResult>;

// guide fonts carry no emoji; a fallback face would fail the font check
const clean = (v: unknown) => String(v ?? "").replace(/\p{Extended_Pictographic}|[*_~]|\u{FE0F}|\u{200D}|\p{Regional_Indicator}/gu, "").trim();

export function guideRequest(o: Row): { facts: Row; mustAppear: string[] } {
  const link = (o.links ?? [])[0] ?? null;
  const details: string[] = [];
  let used = 0;
  for (const raw of String(o.originalText ?? "").split("\n")) {
    const line = clean(raw);
    if (!line || line === clean(o.title) || /^(Organization|Deadline|Official link|Source page):|^https?:\/\/\S+$/i.test(line)) continue;
    if ((used += line.length) > 6000) break;
    details.push(line.slice(0, 900));
  }
  return {
    facts: {
      id: o.id,
      title: clean(o.title).slice(0, 160),
      categoryLabel: categoryLabel(o.category),
      facts: [
        ["الجهة المقدِّمة", clean(o.organization).slice(0, 120)],
        ["آخر موعد", o.deadline ?? ""],
        ["السن", clean(o.ages).slice(0, 80)],
        ["التمويل", clean(o.funding).slice(0, 120)],
      ],
      link,
      details,
    },
    mustAppear: [o.deadline, link].filter(Boolean) as string[],
  };
}

/** The verified opportunities closing soonest. Nothing unverified goes into a report. */
export function weeklyRequest(list: Row[], today = now().slice(0, 10)): { facts: Row; mustAppear: string[] } {
  const until = new Date(Date.parse(today) + 45 * 86_400_000).toISOString().slice(0, 10);
  const items = list
    .filter((o) => o.verification === "verified" && ["approved", "scheduled", "published"].includes(o.state) && o.deadline >= today && o.deadline <= until)
    .sort((a, b) => String(a.deadline).localeCompare(String(b.deadline)))
    .slice(0, 15)
    .map((o) => ({ title: clean(o.title).slice(0, 110), organization: clean(o.organization).slice(0, 80), deadline: o.deadline, link: (o.links ?? [])[0] ?? null }));
  if (!items.length) throw new Error("nothing to report: verify and approve opportunities whose deadline is within 45 days");
  return { facts: { kind: "weekly", id: 0, title: `تقرير فرص الأسبوع ${today}`, date: today, items }, mustAppear: items.map((i) => i.deadline) };
}

/** Where the container keeps Chromium; on a computer Playwright's own default is right. */
const browsers = (): Record<string, string> => (process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {});

export function apexOneRunner(home: string): Runner | null {
  const python = path.join(home, ".venv", "bin", "python");
  if (!existsSync(python) || !existsSync(path.join(home, "apex_one"))) return null;
  return (request) =>
    new Promise((resolve, reject) => {
      // no platform secrets reach the child, and it writes nothing into the APEX ONE copy
      const child = spawn(python, [BRIDGE], {
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PYTHONPATH: home, PYTHONDONTWRITEBYTECODE: "1", LANG: "C.UTF-8", ...browsers() },
        timeout: 300_000,
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
      child.on("error", reject);
      child.on("close", (code) => {
        try {
          if (code !== 0) throw new Error(err.trim().split("\n").pop() || `exit ${code}`);
          resolve(JSON.parse(out.trim().split("\n").pop()!) as GuideResult);
        } catch (error) {
          reject(error as Error);
        }
      });
      child.stdin.end(JSON.stringify(request));
    });
}

export class Documents {
  private busy: number | null = null;

  constructor(
    private readonly db: Db,
    private readonly opportunities: Opportunities,
    private readonly dir: string,
    private readonly runner: Runner | null,
    private readonly checkLink: (url: string) => Promise<string>,
    private readonly logger: Logger,
    private readonly changed: (topic: string) => void,
  ) {
    db.run("UPDATE documents SET status='failed', error='interrupted by a restart' WHERE status='building'");
  }

  get available(): boolean {
    return Boolean(this.runner);
  }

  get(id: number): { status: string; pages: number | null; checks: Check[]; evaluated: string[]; error: string | null; createdAt: string } | null {
    const row = this.db.get("SELECT * FROM documents WHERE opportunity_id=?", id);
    if (!row) return null;
    const report = JSON.parse(row.report || "{}") as { checks?: Check[]; evaluated?: string[] };
    return { status: row.status, pages: row.pages, checks: report.checks ?? [], evaluated: report.evaluated ?? [], error: row.error, createdAt: row.created_at };
  }

  /** Resolves when the build has finished; the status row says how it went. Id 0 is the weekly report. */
  async build(id: number): Promise<void> {
    const o = id ? this.opportunities.get(id) : null;
    const weekly = id ? null : weeklyRequest(this.opportunities.list({ limit: 500 }));
    if (!this.runner) throw new Error("APEX ONE is not installed on this server");
    if (this.busy !== null) throw new Error("another guide is being built; try again in a minute");
    this.busy = id;
    this.db.run(
      "INSERT INTO documents (opportunity_id, status, report, created_at) VALUES (?, 'building', '{}', ?) ON CONFLICT(opportunity_id) DO UPDATE SET status='building', error=NULL, report='{}', pages=NULL, path=NULL, created_at=excluded.created_at",
      id, now(),
    );
    this.changed("creative");
    try {
      const out = path.join(this.dir, String(id));
      await ensurePrivateDir(out);
      const request = weekly ?? guideRequest(o!);
      const result = await this.runner({ ...request, out });
      if (result.error || !result.pdf) throw new Error(result.error || "no PDF was produced");
      const checks = o ? await this.checks(o, result, request.facts.link) : await this.weeklyChecks(result, request.facts.items);
      this.db.run("UPDATE documents SET status='ready', pages=?, path=?, report=? WHERE opportunity_id=?",
        result.pages, result.pdf, JSON.stringify({ checks, evaluated: result.evaluated }), id);
    } catch (error) {
      this.db.run("UPDATE documents SET status='failed', error=? WHERE opportunity_id=?", String((error as Error).message).slice(0, 300), id);
      this.logger.warn("guide_failed", { opportunity: id, error });
    } finally {
      this.busy = null;
      this.changed("creative");
    }
  }

  private async weeklyChecks(result: GuideResult, items: Row[]): Promise<Check[]> {
    const checks = this.engineChecks(result);
    for (const item of items) {
      const status = item.link ? await this.checkLink(item.link) : "missing";
      if (status !== "ok") checks.push({ severity: /HTTP (404|410)/.test(status) ? "error" : "warning", message: `${item.title}: application link ${status}` });
    }
    return checks;
  }

  private engineChecks(result: GuideResult): Check[] {
    const checks: Check[] = result.findings.map((f) => ({
      severity: f.severity === "critical" ? "error" : "warning",
      message: `${f.page ?? ""} ${f.check}: ${f.message}`.trim().slice(0, 300),
    }));
    for (const value of result.missing) checks.push({ severity: "error", message: `missing from the PDF: ${value}` });
    return checks;
  }

  private async checks(o: Row, result: GuideResult, link: string | null): Promise<Check[]> {
    const checks = this.engineChecks(result);
    if (o.deadline && o.deadline < now().slice(0, 10)) checks.push({ severity: "error", message: `the deadline has passed: ${o.deadline}` });
    if (!o.deadline) checks.push({ severity: "warning", message: "no deadline was found for this opportunity" });
    if (o.verification !== "verified") checks.push({ severity: "warning", message: "the facts have not been verified against the provider" });
    if (!link) checks.push({ severity: "warning", message: "no application link" });
    else {
      const status = await this.checkLink(link);
      if (status !== "ok") checks.push({ severity: /HTTP (404|410)/.test(status) ? "error" : "warning", message: `application link ${status}` });
    }
    return checks;
  }

  approve(id: number): void {
    const doc = this.get(id);
    if (doc?.status !== "ready") throw new Error("build the guide first");
    if (doc.checks.some((c) => c.severity === "error")) throw new Error("fix the errors, then build the guide again");
    this.db.run("UPDATE documents SET status='approved' WHERE opportunity_id=?", id);
    this.changed("creative");
  }

  file(id: number): string | null {
    const row = this.db.get("SELECT path FROM documents WHERE opportunity_id=?", id);
    if (!row?.path) return null;
    // rebuilt from our own folder, so a moved data folder keeps working
    return path.join(this.dir, String(id), "candidate", "final.pdf");
  }

  forget(id: number): void {
    rmSync(path.join(this.dir, String(id)), { recursive: true, force: true });
    this.db.run("DELETE FROM documents WHERE opportunity_id=?", id);
  }
}
