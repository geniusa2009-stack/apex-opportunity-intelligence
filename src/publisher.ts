/**
 * The only path to outbound WhatsApp messages: a persistent queue that checks
 * the emergency stop, destination allowlist, consent, approval and rate limits
 * right before each send, and never sends the same item twice on its own.
 */
import { readFileSync } from "node:fs";

import type { Accounts } from "./accounts.js";
import type { Db, Row } from "./db.js";
import { now } from "./db.js";
import type { Logger } from "./logger.js";
import type { Opportunities } from "./opportunities.js";
import { NotSentError } from "./provider.js";
import { getSettings } from "./settings.js";

const PUBLISHABLE = ["approved", "scheduled", "published"];

const CATEGORY_AR: Record<string, string> = {
  scholarship: "منحة دراسية", competition: "مسابقة", internship: "تدريب", fellowship: "زمالة", exchange: "تبادل", conference: "مؤتمر",
  volunteering: "تطوع", course: "دورة", research: "فرصة بحثية", program: "برنامج تعليمي", other: "فرصة",
};

/** Lines whose value is unknown are left out rather than filled in. */
export function render(template: string, o: Row, lang: "ar" | "en"): string {
  const values: Record<string, string> = {
    title: o.title, organization: o.organization ?? "", category: lang === "ar" ? (CATEGORY_AR[o.category] ?? "") : o.category,
    funding: o.funding ?? "", ages: o.ages ?? "", countries: (o.countries as string[]).join(lang === "ar" ? "، " : ", "),
    eligibility: o.eligibility ?? "", fees: o.fees ?? "", deadline: o.deadline ?? o.deadlineText ?? "",
    link: (o.links as string[]).join("\n"), summary: o.summary ?? "",
  };
  return template
    .split("\n")
    .filter((line) => ![...line.matchAll(/\{(\w+)\}/g)].some((m) => !values[m[1]!]))
    .map((line) => line.replace(/\{(\w+)\}/g, (_all, key: string) => values[key]!))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export class Publisher {
  private busy = false;

  constructor(
    private readonly db: Db,
    private readonly accounts: Accounts,
    private readonly opportunities: Opportunities,
    private readonly logger: Logger,
    private readonly changed: (topic: string) => void,
  ) {
    // a send interrupted by a crash may or may not have arrived
    db.run("UPDATE jobs SET status='unknown', error='interrupted; check the chat before retrying' WHERE status='sending'");
  }

  preview(opportunityId: number, lang: "ar" | "en"): string {
    const settings = getSettings(this.db);
    const draft = lang === "ar" ? this.db.get("SELECT body FROM drafts WHERE opportunity_id=?", opportunityId) : undefined;
    if (draft) return String(draft.body);
    return render(lang === "en" ? settings.templateEn : settings.templateAr, this.opportunities.get(opportunityId), lang);
  }

  private destination(id: number): Row {
    const row = this.db.get("SELECT * FROM destinations WHERE id=?", id);
    if (!row) throw new Error("destination is not on the allowlist");
    return row;
  }

  private blocked(destination: Row): string | null {
    if (!destination.enabled) return "destination is disabled";
    if (destination.opted_out) return "recipient opted out";
    if (destination.type === "contact" && !destination.consent) return "contact has not consented";
    if (!this.accounts.canPublish(destination.account_id)) return "account is not allowed to publish";
    return null;
  }

  enqueue(input: { opportunityId: number; destinationIds: number[]; body?: string | undefined; image?: boolean; scheduledAt?: string | undefined; actor: string }) {
    const opportunity = this.opportunities.get(input.opportunityId);
    if (!PUBLISHABLE.includes(opportunity.state)) throw new Error("only approved opportunities can be published");
    const when = input.scheduledAt ? new Date(input.scheduledAt) : new Date();
    if (Number.isNaN(when.getTime())) throw new Error("invalid schedule time");
    const message = this.db.get("SELECT media_path, media_mime, media_status, via FROM messages WHERE id=?", opportunity.messageRef);
    // a website said it, nobody has checked it: it does not go out
    if (message?.via === "web" && opportunity.verification !== "verified") throw new Error("this came from a website: check it against the official source and mark it verified first");
    const poster = this.db.get("SELECT path FROM posters WHERE opportunity_id=?", input.opportunityId);
    const image = input.image !== false && poster ? String(poster.path) : input.image !== false && message?.media_status === "stored" && String(message.media_mime).startsWith("image/") ? String(message.media_path) : null;
    const results: Array<{ destinationId: number; jobId?: number; error?: string }> = [];
    for (const id of input.destinationIds) {
      try {
        const destination = this.destination(id);
        const reason = this.blocked(destination);
        if (reason) throw new Error(reason);
        if (this.db.get("SELECT 1 FROM jobs WHERE opportunity_id=? AND destination_jid=? AND status<>'cancelled'", input.opportunityId, destination.jid)) {
          throw new Error("already queued or published to this destination");
        }
        const lang = destination.language === "en" ? "en" : "ar";
        const body = (input.body?.trim() || this.preview(input.opportunityId, lang)).slice(0, 4000);
        const { id: jobId } = this.db.run(
          `INSERT INTO jobs (opportunity_id, destination_id, destination_jid, account_id, body, image_path, scheduled_at, status, created_by, created_at)
           VALUES (?,?,?,?,?,?,?,'queued',?,?)`,
          input.opportunityId, id, destination.jid, destination.account_id, body, image, when.toISOString(), input.actor, now(),
        );
        results.push({ destinationId: id, jobId });
      } catch (error) {
        results.push({ destinationId: id, error: (error as Error).message });
      }
    }
    if (results.some((r) => r.jobId)) {
      if (when.getTime() > Date.now() + 60_000 && opportunity.state === "approved") this.opportunities.setState(input.opportunityId, "scheduled", input.actor);
      this.db.audit(input.actor, "publish.queued", `opportunity ${input.opportunityId}, ${results.filter((r) => r.jobId).length} destination(s)`);
      this.changed("publishing");
    }
    return results;
  }

  action(jobId: number, action: "pause" | "resume" | "cancel" | "retry", confirmDuplicateRisk = false): void {
    const job = this.db.get("SELECT * FROM jobs WHERE id=?", jobId);
    if (!job) throw new Error("job not found");
    const move = (from: string[], to: string) => {
      if (!from.includes(job.status)) throw new Error(`cannot ${action} a ${job.status} job`);
      this.db.run("UPDATE jobs SET status=?, error=NULL WHERE id=?", to, jobId);
    };
    if (action === "pause") move(["queued"], "paused");
    else if (action === "resume") move(["paused"], "queued");
    else if (action === "cancel") move(["queued", "paused", "failed", "unknown"], "cancelled");
    else {
      if (job.status === "unknown" && !confirmDuplicateRisk) throw new Error("delivery is uncertain; confirm that it did not arrive");
      move(["failed", "unknown"], "queued");
    }
    this.db.audit("admin", `publish.${action}`, `job ${jobId}`);
    this.changed("publishing");
  }

  private allowedNow(accountId: number): boolean {
    const s = getSettings(this.db);
    const since = (ms: number) => new Date(Date.now() - ms).toISOString();
    // every attempt counts, successful or not
    const attempts = (from: string) =>
      Number(this.db.get("SELECT COUNT(*) AS n FROM audit WHERE action='publish.attempt' AND detail LIKE ? AND ts>?", `account ${accountId} %`, from)!.n);
    return !attempts(since(s.minIntervalSeconds * 1000)) && attempts(since(3600_000)) < s.maxPerHour && attempts(since(86_400_000)) < s.maxPerDay;
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const due = this.db.all("SELECT * FROM jobs WHERE status='queued' AND scheduled_at<=? ORDER BY scheduled_at, id", now());
      for (const job of due) {
        if (getSettings(this.db).emergencyStop) return;
        if (!this.allowedNow(job.account_id)) continue;
        await this.deliver(job);
      }
    } finally {
      this.busy = false;
    }
  }

  private async deliver(job: Row): Promise<void> {
    const fail = (status: "failed" | "cancelled" | "unknown", error: string) => {
      this.db.run("UPDATE jobs SET status=?, error=? WHERE id=?", status, error.slice(0, 300), job.id);
      this.changed("publishing");
    };
    const destination = this.db.get("SELECT * FROM destinations WHERE id=?", job.destination_id);
    const reason = destination ? this.blocked(destination) : "destination removed";
    if (reason) return fail("cancelled", reason);
    if (!PUBLISHABLE.includes(this.opportunities.get(job.opportunity_id).state)) return fail("cancelled", "no longer approved");
    let provider;
    try {
      provider = this.accounts.provider(job.account_id);
    } catch {
      return; // stays queued until the account is back
    }
    let image: Buffer | undefined;
    try {
      image = job.image_path ? readFileSync(job.image_path) : undefined;
    } catch {
      return fail("failed", "attached image is missing");
    }
    const messageId = job.wa_message_id ?? provider.newMessageId();
    this.db.run("UPDATE jobs SET status='sending', wa_message_id=?, attempts=attempts+1 WHERE id=?", messageId, job.id);
    this.db.audit("system", "publish.attempt", `account ${job.account_id} job ${job.id}`);
    try {
      await provider.send(job.destination_jid, { text: job.body, image }, messageId);
      this.db.run("UPDATE jobs SET status='sent', sent_at=?, error=NULL WHERE id=?", now(), job.id);
      this.opportunities.setState(job.opportunity_id, "published", "system");
      this.changed("publishing");
    } catch (error) {
      this.logger.warn("publish_failed", { job: job.id, error });
      if (error instanceof NotSentError) fail("failed", error.message);
      else fail("unknown", "no confirmation; check the chat before retrying");
    }
  }
}
