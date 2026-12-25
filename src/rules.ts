/** Automation: conditions on an opportunity → editorial state and, only if explicitly enabled, publishing. */
import type { Db, Row } from "./db.js";
import { now } from "./db.js";
import type { Opportunities, State } from "./opportunities.js";
import type { Publisher } from "./publisher.js";
import { getSettings } from "./settings.js";

export interface Conditions {
  sources?: number[];
  categories?: string[];
  languages?: string[];
  fundingTypes?: string[];
  countries?: string[];
  minConfidence?: number;
  requireDeadline?: boolean;
  deadlineWithinDays?: number;
}

export interface Actions {
  setState?: "needs_verification" | "ready_for_review" | "approved" | "rejected" | "archived" | "";
  destinations?: number[];
  delayMinutes?: number;
  autoPublish?: boolean;
}

export function matches(c: Conditions, o: Row, today = new Date()): boolean {
  const any = <T>(wanted: T[] | undefined, value: T) => !wanted?.length || wanted.includes(value);
  if (!any(c.sources, o.sourceId) || !any(c.categories, o.category) || !any(c.languages, o.language)) return false;
  if (!any(c.fundingTypes, o.fundingType)) return false;
  if (c.countries?.length && !c.countries.some((x) => (o.countries as string[]).includes(x))) return false;
  if (c.minConfidence && o.confidence < c.minConfidence) return false;
  if (c.requireDeadline && !o.deadline) return false;
  if (c.deadlineWithinDays) {
    if (!o.deadline) return false;
    const days = (Date.parse(o.deadline) - Date.parse(today.toISOString().slice(0, 10))) / 86_400_000;
    if (days < 0 || days > c.deadlineWithinDays) return false;
  }
  return true;
}

export class Rules {
  constructor(private readonly db: Db, private readonly opportunities: Opportunities, private readonly publisher: Publisher) {}

  list(): Row[] {
    return this.db.all("SELECT * FROM rules ORDER BY id").map((r) => ({
      id: r.id, name: r.name, enabled: Boolean(r.enabled), conditions: JSON.parse(r.conditions), actions: JSON.parse(r.actions),
    }));
  }

  save(rule: { id?: number; name: string; enabled: boolean; conditions: Conditions; actions: Actions }): number {
    if (!rule.name?.trim()) throw new Error("rule name is required");
    if (rule.actions.setState && !["needs_verification", "ready_for_review", "approved", "rejected", "archived"].includes(rule.actions.setState)) {
      throw new Error("invalid rule action");
    }
    const values = [rule.name.slice(0, 80), rule.enabled ? 1 : 0, JSON.stringify(rule.conditions ?? {}), JSON.stringify(rule.actions ?? {})] as const;
    if (rule.id) {
      this.db.run("UPDATE rules SET name=?, enabled=?, conditions=?, actions=? WHERE id=?", ...values, rule.id);
      return rule.id;
    }
    return this.db.run("INSERT INTO rules (name, enabled, conditions, actions, created_at) VALUES (?,?,?,?,?)", ...values, now()).id;
  }

  private autoAllowed(actions: Actions): boolean {
    const s = getSettings(this.db);
    return Boolean(actions.autoPublish) && s.autoPublish && !s.manualApproval && !s.emergencyStop;
  }

  /** What a rule would do. Changes nothing and sends nothing. */
  dryRun(conditions: Conditions, actions: Actions) {
    const found = this.opportunities.list({ limit: 500 }).filter((o) => matches(conditions, o));
    return {
      matched: found.length,
      wouldPublish: this.autoAllowed(actions) && Boolean(actions.destinations?.length),
      samples: found.slice(0, 20).map((o) => ({ id: o.id, title: o.title, state: o.state, newState: actions.setState || o.state })),
    };
  }

  apply(opportunityId: number): void {
    for (const rule of this.list()) {
      if (!rule.enabled) continue;
      const o = this.opportunities.get(opportunityId);
      if (!matches(rule.conditions, o)) continue;
      const actions = rule.actions as Actions;
      let state = actions.setState as State | "" | undefined;
      // approval by a rule counts as automation, so it needs manual approval off
      if (state === "approved" && getSettings(this.db).manualApproval) state = "ready_for_review";
      if (state) this.opportunities.setState(opportunityId, state, `rule:${rule.name}`);
      if (this.autoAllowed(actions) && actions.destinations?.length && this.opportunities.get(opportunityId).state === "approved") {
        this.publisher.enqueue({
          opportunityId,
          destinationIds: actions.destinations,
          scheduledAt: new Date(Date.now() + (actions.delayMinutes ?? 0) * 60_000).toISOString(),
          actor: `rule:${rule.name}`,
        });
      }
    }
  }
}
