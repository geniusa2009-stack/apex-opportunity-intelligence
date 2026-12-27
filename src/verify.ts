/**
 * Evidence for a person checking an opportunity against its provider. It never marks
 * anything verified by itself: it says what the official page shows and what it could not see.
 */
import type { Row } from "./db.js";
import type { Fetcher } from "./web/fetch.js";
import { parsePage } from "./web/parse.js";

export type LinkKind = "ok" | "broken" | "restricted" | "temporary" | "unchecked" | "none";

export interface OfficialCheck {
  link: string | null;
  kind: LinkKind;
  status: number | null;
  /** null when there is no deadline to look for, or the page could not be read */
  deadlineOnPage: boolean | null;
  titleWords: { found: number; of: number } | null;
}

/** Only 404 and 410 say a page is gone. A refusal (403, 401, 429…) says nothing about the link. */
export function linkKind(status: number): LinkKind {
  if (status === 200) return "ok";
  if (status === 404 || status === 410) return "broken";
  if (status === 408 || status === 425 || status >= 500) return "temporary";
  return "restricted";
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function dateForms(iso: string): string[] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return [];
  const [, y, mm, dd] = match as unknown as [string, string, string, string];
  const d = Number(dd);
  const month = MONTHS[Number(mm) - 1];
  if (!month) return [];
  const forms = [iso, `${dd}/${mm}/${y}`, `${dd}.${mm}.${y}`];
  for (const name of [month, month.slice(0, 3)]) {
    for (const day of [String(d), dd]) forms.push(`${day} ${name} ${y}`, `${name} ${day} ${y}`, `${day}th ${name} ${y}`, `${name} ${day}th ${y}`);
  }
  return forms;
}

const plain = (v: string) => v.toLowerCase().replace(/[,]/g, " ").replace(/\s+/g, " ");

export async function officialCheck(fetcher: Fetcher, o: Row): Promise<OfficialCheck> {
  const link: string | null = (o.links ?? [])[0] ?? null;
  const none = { link, status: null, deadlineOnPage: null, titleWords: null };
  if (!link) return { ...none, kind: "none" };
  let res;
  try {
    res = await fetcher.get(link);
  } catch {
    // robots.txt, TLS trouble, a time-out: not evidence that the page is gone
    return { ...none, kind: "unchecked" };
  }
  const kind = linkKind(res.status);
  if (kind !== "ok") return { ...none, kind, status: res.status };
  const page = parsePage(res.body, link);
  const text = plain(`${page.title} ${page.text}`);
  const words = [...new Set(plain(String(o.title)).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 && !/^\d+$/.test(w)))];
  const forms = dateForms(String(o.deadline ?? ""));
  return {
    link,
    kind,
    status: res.status,
    deadlineOnPage: forms.length ? forms.some((f) => text.includes(f)) : null,
    titleWords: words.length ? { found: words.filter((w) => text.includes(w)).length, of: words.length } : null,
  };
}
