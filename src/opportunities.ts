/** Pipeline (detect → extract → dedupe → rules), editorial states and history. */
import { aiExtract, judgeDuplicate, type AiConfig } from "./ai.js";
import type { Db, Row } from "./db.js";
import { now } from "./db.js";
import { CATEGORIES, extract, linkKey, normalizeText, similarity, type Extracted } from "./extract.js";
import type { Logger } from "./logger.js";

export const STATES = [
  "new", "processing", "needs_verification", "ready_for_review", "approved", "scheduled", "published", "rejected", "archived",
] as const;
export type State = (typeof STATES)[number];

const EDITABLE: Record<string, string> = {
  title: "title", organization: "organization", deadline: "deadline", ages: "ages", countries: "countries", eligibility: "eligibility",
  funding: "funding", fundingType: "funding_type", fees: "fees", links: "links", summary: "summary", category: "category",
  language: "language",
};

export function toOpportunity(row: Row): Row {
  return {
    id: row.id, state: row.state, category: row.category, title: row.title, organization: row.organization, deadline: row.deadline,
    deadlineText: row.deadline_text, ages: row.ages, countries: JSON.parse(row.countries), eligibility: row.eligibility,
    funding: row.funding, fundingType: row.funding_type, fees: row.fees, links: JSON.parse(row.links), summary: row.summary,
    language: row.language, confidence: row.confidence, method: row.method, verification: row.verification,
    createdAt: row.created_at, updatedAt: row.updated_at, messageRef: row.message_ref,
    sourceId: row.source_id, sourceName: row.source_name, sourceType: row.source_type, originalText: row.text,
    originalAt: row.ts ? new Date(row.ts * 1000).toISOString() : null, hasImage: row.media_status === "stored" && String(row.media_mime).startsWith("image/"),
    hasFile: row.media_status === "stored", copies: row.copies ?? 1, similar: row.similar ?? 0,
  };
}

const SELECT = `SELECT o.*, m.source_id, m.source_name, m.source_type, m.text, m.ts, m.media_status, m.media_mime,
  (SELECT COUNT(*) FROM attributions a WHERE a.opportunity_id=o.id) AS copies,
  (SELECT COUNT(*) FROM duplicate_suggestions d JOIN opportunities x ON x.id=d.other_id WHERE d.opportunity_id=o.id AND d.status='open' AND x.state<>'archived') AS similar
  FROM opportunities o JOIN messages m ON m.id=o.message_ref`;

export interface PipelineDeps {
  db: Db;
  logger: Logger;
  ai: () => AiConfig;
  onCreated: (opportunityId: number) => void;
}

export class Opportunities {
  constructor(private readonly deps: PipelineDeps) {}

  private get db(): Db {
    return this.deps.db;
  }

  history(id: number, actor: string, action: string, detail = ""): void {
    this.db.run("INSERT INTO history (opportunity_id, ts, actor, action, detail) VALUES (?,?,?,?,?)", id, now(), actor, action, detail.slice(0, 1000));
  }

  private findDuplicate(norm: string, data: Extracted): { id: number; match: string } | undefined {
    const rows = this.db.all("SELECT id, norm_text, links, deadline, category FROM opportunities ORDER BY id DESC LIMIT 1000");
    const keys = data.links.map(linkKey).filter(Boolean);
    for (const row of rows) {
      if (row.norm_text === norm) return { id: row.id, match: "exact" };
    }
    for (const row of rows) {
      const theirs = (JSON.parse(row.links) as string[]).map(linkKey);
      const clash = data.deadline && row.deadline && data.deadline !== row.deadline;
      const text = similarity(norm, row.norm_text);
      // the same application page, date and type also matches across languages
      const sameCall = data.deadline && row.deadline === data.deadline && row.category === data.category;
      if (!clash && keys.some((k) => theirs.includes(k)) && (text >= 0.15 || sameCall)) return { id: row.id, match: "link" };
      if (!clash && text >= 0.6) return { id: row.id, match: "similar" };
    }
    return undefined;
  }

  /** Earlier opportunities that could be the same one in other words. */
  private candidates(data: Extracted): Row[] {
    const rows = this.db.all(`${SELECT} WHERE o.state<>'archived' ORDER BY o.id DESC LIMIT 300`);
    return rows
      .filter((r) => !data.deadline || !r.deadline || data.deadline === r.deadline)
      .map((r) => {
        const shared = (JSON.parse(r.countries) as string[]).filter((c) => data.countries.includes(c)).length;
        const score = (data.deadline && r.deadline === data.deadline ? 3 : 0) + (r.category === data.category ? 2 : 0) + Math.min(shared, 2);
        return { ...r, shared, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);
  }

  /**
   * AI comparison when a provider is configured (also across languages);
   * otherwise matching fields only, which is never merged automatically.
   */
  private async semanticMatch(config: AiConfig, text: string, data: Extracted): Promise<{ id: number; certain: boolean; method: string; reason: string } | undefined> {
    const found = this.candidates(data);
    if (!found.length) return undefined;
    if (config.provider !== "none") {
      try {
        const verdict = await judgeDuplicate(config, text, found.map((r) => ({ id: r.id as number, text: String(r.text) })));
        if (!verdict.matchId) return undefined;
        return { id: verdict.matchId, certain: verdict.certainty === "certain", method: "ai", reason: verdict.reason };
      } catch (error) {
        this.aiFailed(error);
      }
    }
    const same = found.find(
      (r) =>
        r.category === data.category && data.deadline && r.deadline === data.deadline &&
        (r.shared > 0 || (data.organization && r.organization === data.organization) || similarity(normalizeText(data.title), normalizeText(r.title)) >= 0.2),
    );
    return same && { id: same.id as number, certain: false, method: "fields", reason: "same category and deadline" };
  }

  private aiFailed(error: unknown): void {
    this.deps.logger.warn("ai_failed_using_rules", { error });
    this.db.setSetting("aiLastError", { at: now(), message: String((error as Error).message).slice(0, 200) });
  }

  private attribute(id: number, message: Row, match: string): void {
    this.db.run("INSERT OR IGNORE INTO attributions VALUES (?,?,?)", id, message.id, match);
    this.db.count("duplicate_opportunities");
    this.history(id, "system", "duplicate_attributed", `${match} from ${message.source_name}`);
    this.db.run("UPDATE messages SET processed='duplicate' WHERE id=?", message.id);
  }

  dismissSuggestion(id: number, other: number): void {
    this.db.run("UPDATE duplicate_suggestions SET status='dismissed' WHERE opportunity_id=? AND other_id=?", id, other);
    this.history(id, "admin", "not_duplicate", `of #${other}`);
  }

  async process(messageRef: number): Promise<void> {
    const message = this.db.get("SELECT * FROM messages WHERE id=?", messageRef);
    if (!message) return;
    const mark = (value: string) => this.db.run("UPDATE messages SET processed=? WHERE id=?", value, messageRef);
    const text = String(message.text);
    let data: Extracted & { summary?: string | null } = extract(text);
    let method = "rules";
    const config = this.deps.ai();
    if (config.provider !== "none" && text.length >= 40) {
      try {
        data = await aiExtract(config, text, data);
        method = `ai:${config.provider}`;
        this.db.setSetting("aiLastError", null);
      } catch (error) {
        this.aiFailed(error);
      }
    }
    if (!data.isOpportunity) return void mark("not_opportunity");
    const source = this.db.get("SELECT categories FROM sources WHERE id=?", message.source_id);
    const wanted = String(source?.categories ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (wanted.length && !wanted.includes(data.category)) return void mark("filtered");

    const norm = normalizeText(text);
    const duplicate = this.findDuplicate(norm, data);
    if (duplicate) return this.attribute(duplicate.id, message, duplicate.match);
    const semantic = await this.semanticMatch(config, text, data);
    if (semantic?.certain) return this.attribute(semantic.id, message, "semantic");
    const state: State = data.confidence < 0.6 || !data.links.length ? "needs_verification" : "ready_for_review";
    const stamp = now();
    const id = this.db.tx(() => {
      const created = this.db.run(
        `INSERT INTO opportunities (message_ref, state, category, title, organization, deadline, deadline_text, ages, countries,
           eligibility, funding, funding_type, fees, links, summary, language, confidence, method, norm_text, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        messageRef, state, data.category, data.title, data.organization, data.deadline, data.deadlineText, data.ages,
        JSON.stringify(data.countries), data.eligibility, data.funding, data.fundingType, data.fees, JSON.stringify(data.links),
        data.summary ?? null, data.language, data.confidence, method, norm, stamp, stamp,
      ).id;
      this.db.run("INSERT INTO attributions VALUES (?,?,'origin')", created, messageRef);
      mark("done");
      return created;
    });
    this.history(id, "system", "collected", `${method}, confidence ${data.confidence}`);
    if (semantic) this.db.run("INSERT OR IGNORE INTO duplicate_suggestions (opportunity_id, other_id, method, reason) VALUES (?,?,?,?)", id, semantic.id, semantic.method, semantic.reason);
    this.deps.onCreated(id);
  }

  list(filter: { state?: string; category?: string; q?: string; source?: string; sort?: string; limit?: number } = {}): Row[] {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (filter.state) {
      const states = filter.state.split(",");
      where.push(`o.state IN (${states.map(() => "?").join(",")})`);
      args.push(...states);
    }
    if (filter.category) {
      where.push("o.category=?");
      args.push(filter.category);
    }
    if (filter.source) {
      where.push("m.source_id=?");
      args.push(Number(filter.source));
    }
    if (filter.q) {
      where.push("(o.title LIKE ? OR m.text LIKE ? OR o.organization LIKE ?)");
      args.push(...Array(3).fill(`%${filter.q}%`));
    }
    const order = filter.sort === "deadline" ? "o.deadline IS NULL, o.deadline" : filter.sort === "confidence" ? "o.confidence DESC" : "m.ts DESC";
    return this.db
      .all(`${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${order} LIMIT ?`, ...args, Math.min(filter.limit ?? 200, 500))
      .map(toOpportunity);
  }

  get(id: number): Row {
    const row = this.db.get(`${SELECT} WHERE o.id=?`, id);
    if (!row) throw new Error("opportunity not found");
    return toOpportunity(row);
  }

  detail(id: number): Row {
    return {
      ...this.get(id),
      suggestions: this.db.all(
        "SELECT s.other_id AS otherId, s.method, s.reason, o.title FROM duplicate_suggestions s JOIN opportunities o ON o.id=s.other_id WHERE s.opportunity_id=? AND s.status='open' AND o.state<>'archived'",
        id,
      ),
      history: this.db.all("SELECT ts, actor, action, detail FROM history WHERE opportunity_id=? ORDER BY id DESC", id),
      attributions: this.db.all(
        "SELECT m.source_name AS source, m.ts, a.match, m.id AS messageRef FROM attributions a JOIN messages m ON m.id=a.message_ref WHERE a.opportunity_id=?",
        id,
      ),
    };
  }

  edit(id: number, patch: Row): Row {
    const before = this.get(id);
    const changed: string[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const column = EDITABLE[key];
      if (!column || JSON.stringify(before[key]) === JSON.stringify(value)) continue;
      if (key === "category" && !(CATEGORIES as readonly string[]).includes(String(value))) throw new Error("invalid category");
      if (key === "title" && !String(value).trim()) throw new Error("title is required");
      if (key === "deadline" && value && !/^\d{4}-\d\d-\d\d$/.test(String(value))) throw new Error("deadline must be YYYY-MM-DD");
      let stored: string | null;
      if (key === "countries" || key === "links") {
        const items = (Array.isArray(value) ? value : []).map((v) => String(v).trim()).filter(Boolean);
        if (key === "links" && items.some((l) => !/^(https?:\/\/|www\.)/i.test(l))) throw new Error("links must be http(s)");
        stored = JSON.stringify(items);
      } else stored = value === null || value === "" ? null : String(value).slice(0, 2000);
      this.db.run(`UPDATE opportunities SET ${column}=?, updated_at=? WHERE id=?`, stored, now(), id);
      changed.push(key);
    }
    if (changed.length) this.history(id, "admin", "edited", changed.join(", "));
    return this.get(id);
  }

  setState(id: number, state: State, actor = "admin"): void {
    if (!STATES.includes(state)) throw new Error("invalid state");
    const current = this.get(id).state as State;
    if (current === state) return;
    this.db.run("UPDATE opportunities SET state=?, updated_at=? WHERE id=?", state, now(), id);
    if (state === "rejected" || state === "archived") {
      this.db.run("UPDATE jobs SET status='cancelled', error='opportunity withdrawn' WHERE opportunity_id=? AND status IN ('queued','paused')", id);
    }
    this.history(id, actor, "state", `${current} → ${state}`);
  }

  verify(id: number, verified: boolean): void {
    this.db.run("UPDATE opportunities SET verification=?, updated_at=? WHERE id=?", verified ? "verified" : "unverified", now(), id);
    this.history(id, "admin", verified ? "verified" : "unverified");
  }

  /** `from` becomes an attribution of `into` and is archived. */
  merge(into: number, from: number): void {
    if (into === from) throw new Error("choose two different opportunities");
    this.get(into);
    this.get(from);
    this.db.tx(() => {
      for (const a of this.db.all("SELECT message_ref FROM attributions WHERE opportunity_id=?", from)) {
        this.db.run("INSERT OR IGNORE INTO attributions VALUES (?,?,'merged')", into, a.message_ref as number);
      }
    });
    this.setState(from, "archived");
    this.db.run("UPDATE duplicate_suggestions SET status='merged' WHERE (opportunity_id=? AND other_id=?) OR (opportunity_id=? AND other_id=?)", into, from, from, into);
    this.history(into, "admin", "merged", `from #${from}`);
    this.db.count("duplicate_opportunities");
  }
}
