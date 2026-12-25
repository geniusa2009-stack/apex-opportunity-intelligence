/**
 * Deterministic Arabic/English extraction. It only reports what the text says:
 * a field with no evidence stays null, and a date without a year is never
 * turned into a calendar date.
 */
import { language } from "./ingest.js";
import { extractUrls } from "./normalize.js";

export const CATEGORIES = [
  "scholarship", "competition", "internship", "fellowship", "exchange", "conference",
  "volunteering", "course", "research", "program", "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Extracted {
  isOpportunity: boolean;
  category: Category;
  title: string;
  organization: string | null;
  deadline: string | null;
  deadlineText: string | null;
  ages: string | null;
  countries: string[];
  eligibility: string | null;
  funding: string | null;
  fundingType: "fully_funded" | "partially_funded" | "paid" | "free" | null;
  fees: string | null;
  links: string[];
  language: "ar" | "en" | "mixed";
  confidence: number;
}

const KEYWORDS: Array<[Category, RegExp]> = [
  ["fellowship", /fellowship|زمالة/i],
  ["internship", /internship|intern\b|تدريب (صيفي|مدفوع|عملي|داخل)|إنترنشيب|انترنشيب/i],
  ["exchange", /exchange (program|student)|تبادل (ثقافي|طلابي)|برنامج التبادل/i],
  ["scholarship", /scholarship|منحة|منح دراسية/i],
  ["competition", /competition|hackathon|olympiad|contest|challenge|مسابقة|هاكاثون|أولمبياد|اولمبياد|تحدي/i],
  ["conference", /conference|summit|forum|model united nations|\bmun\b|مؤتمر|قمة|ملتقى|منتدى/i],
  ["volunteering", /volunteer|تطوع|متطوعين/i],
  ["research", /research (program|opportunity|assistant)|فرصة بحثية|برنامج بحثي|البحث العلمي/i],
  ["course", /course|bootcamp|workshop|webinar|كورس|دورة|ورشة|معسكر/i],
  ["program", /program(me)?\b|academy|برنامج|أكاديمية|اكاديمية|مبادرة/i],
];

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7,
  august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
  يناير: 1, فبراير: 2, مارس: 3, أبريل: 4, ابريل: 4, إبريل: 4, مايو: 5, يونيو: 6, يونيه: 6, يوليو: 7, يوليه: 7,
  أغسطس: 8, اغسطس: 8, سبتمبر: 9, أكتوبر: 10, اكتوبر: 10, نوفمبر: 11, ديسمبر: 12,
};

const COUNTRIES: Array<[string, RegExp]> = [
  ["Egypt", /egypt(ian)?|مصر(ي|يين|ية)?(?![\u0621-\u064A])/i], ["Saudi Arabia", /saudi|السعودي/i], ["UAE", /\buae\b|emirat|الإمارات|الامارات/i],
  ["Jordan", /jordan|الأردن|الاردن/i], ["Morocco", /morocc|المغرب/i], ["Qatar", /qatar|قطر(?![\u0621-\u064A])/i],
  ["USA", /\busa\b|united states|أمريكا|امريكا|الولايات المتحدة/i], ["UK", /\buk\b|united kingdom|britain|بريطانيا|المملكة المتحدة/i],
  ["Germany", /german|ألمانيا|المانيا/i], ["Japan", /japan|اليابان/i], ["China", /\bchin(a|ese)\b|الصين/i],
  ["Turkey", /turk(ey|ish)|türkiye|تركيا/i], ["France", /franc(e|ais)|french government|فرنسا/i], ["Italy", /ital(y|ian)|إيطاليا|ايطاليا/i],
  ["Canada", /canad|كندا/i], ["Korea", /korea|كوريا/i], ["Malaysia", /malaysia|ماليزيا/i], ["Russia", /russia|روسيا/i],
  ["All countries", /all (countries|nationalities)|worldwide|international students|جميع (الدول|الجنسيات)|كل الجنسيات|حول العالم/i],
  ["Arab countries", /arab (countries|youth|region)|MENA|الدول العربية|الشباب العربي|الوطن العربي/i],
];

const digits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
const DEADLINE_WORDS = /deadline|apply (by|before)|closes?( on)?\b|closing date|last (day|date)|آخر (موعد|يوم)|اخر (موعد|يوم)|الموعد النهائي|ينتهي التقديم|التقديم حتى|قبل يوم|غلق التقديم|الديدلاين/i;

function iso(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || y < 2020 || y > 2100) return null;
  return date.toISOString().slice(0, 10);
}

export function parseDate(raw: string): string | null {
  const s = digits(raw).toLowerCase();
  let m = /\b(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(s);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  const word = "([a-z\\u0621-\\u064A]+)";
  m = new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${word}\\s*,?\\s*(20\\d\\d)`).exec(s);
  if (m && MONTHS[m[2]!]) return iso(+m[3]!, MONTHS[m[2]!]!, +m[1]!);
  m = new RegExp(`${word}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*(20\\d\\d)`).exec(s);
  if (m && MONTHS[m[1]!]) return iso(+m[3]!, MONTHS[m[1]!]!, +m[2]!);
  // day/month/year, the convention in the sources; ambiguous US order is not guessed
  m = /\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d\d)\b/.exec(s);
  if (m) return iso(+m[3]!, +m[2]!, +m[1]!);
  return null;
}

const line = (lines: string[], re: RegExp): string | null => lines.find((l) => re.test(l))?.slice(0, 300) ?? null;
const clean = (s: string): string => s.replace(/[*_~`]/g, "").replace(/^(?:\s|\p{Extended_Pictographic}|\uFE0F|\u200D|[•\-–|:#])+/u, "").trim();

export function extract(text: string): Extracted {
  const lines = text.split("\n").map((l) => clean(l)).filter(Boolean);
  const links = extractUrls(text);
  const category = KEYWORDS.find(([, re]) => re.test(lines.slice(0, 3).join(" ")))?.[0] ?? KEYWORDS.find(([, re]) => re.test(text))?.[0] ?? "other";

  const at = lines.findIndex((l) => DEADLINE_WORDS.test(l));
  let deadlineText: string | null = null;
  if (at >= 0) {
    const own = lines[at]!;
    // a heading line ("Deadline:") carries its date on the next line
    deadlineText = (/\d|[٠-٩]/.test(own) ? own : `${own} ${lines[at + 1] ?? ""}`).trim().slice(0, 200);
  }
  const deadline = deadlineText ? parseDate(deadlineText) : null;

  const agesMatch = /(?:ages?|aged|between the ages of|السن|العمر|الأعمار|الاعمار)(?:\s*(?:من|from|:))*\s*([0-9٠-٩]{1,2})\s*(?:-|–|to|and|إلى|الى|لـ|ل|حتى)\s*([0-9٠-٩]{1,2})/i.exec(text);
  const funding = line(lines, /fully[- ]funded|partial(ly)?[- ]fund|stipend|covers?\b.*(tuition|travel|accommodation)|ممول(ة)?|تمويل|تغطي|راتب|مكافأة/i);
  const fundingType =
    /fully[- ]funded|ممول(ة)? (ب?الكامل|كليا|كلياً)|تمويل كامل/i.test(text) ? "fully_funded"
    : /partial(ly)?[- ]fund|ممول(ة)? جزئي|تمويل جزئي/i.test(text) ? "partially_funded"
    : /paid internship|stipend|تدريب مدفوع|براتب/i.test(text) ? "paid"
    : /free of charge|free (course|program|to apply)|مجاني(ة)?|بدون رسوم/i.test(text) ? "free"
    : null;

  const orgLine = lines.map((l) => /^(?:organi[sz]ation|organi[sz]ed by|hosted by|offered by|الجهة المنظمة|الجهة المانحة|الجهة|تنظيم)\s*[:-]\s*(.{2,120})$/i.exec(l)).find(Boolean);
  const title = (lines.find((l) => l.length >= 8 && !/^https?:/.test(l)) ?? lines[0] ?? "(no text)").slice(0, 160);

  let score = 0;
  if (category !== "other") score += 0.35;
  if (links.length) score += 0.2;
  if (deadlineText) score += 0.2;
  if (/apply|application|register|التقديم|التسجيل|قدم|سجل|للتقديم|الشروط/i.test(text)) score += 0.2;
  if (funding || fundingType) score += 0.05;

  return {
    isOpportunity: score >= 0.5 && text.length >= 40,
    category,
    title,
    organization: orgLine?.[1]?.trim() ?? null,
    deadline,
    deadlineText,
    ages: agesMatch ? `${digits(agesMatch[1]!)}-${digits(agesMatch[2]!)}` : null,
    countries: COUNTRIES.filter(([, re]) => re.test(text)).map(([name]) => name),
    eligibility: line(lines, /eligib|requirement|open to|must be|applicants? (should|must)|الشروط|شروط (التقديم|القبول)|متاح(ة)? (ل|لكل)|يشترط/i),
    funding,
    fundingType,
    fees: line(lines, /application fee|registration fee|no fees?|رسوم (التقديم|التسجيل)|بدون رسوم|بمصاريف/i),
    links,
    language: language(text),
    confidence: Math.min(0.9, Math.round(score * 100) / 100),
  };
}

// ---- duplicates -------------------------------------------------------------

export function normalizeText(text: string): string {
  return digits(text)
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\u064B-\u065F\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const shingles = (s: string): Set<string> => {
  const words = s.split(" ");
  const out = new Set<string>();
  for (let i = 0; i + 1 < words.length; i++) out.add(words[i] + " " + words[i + 1]);
  return out;
};

export function similarity(a: string, b: string): number {
  const x = shingles(a);
  const y = shingles(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const s of x) if (y.has(s)) common++;
  return common / (x.size + y.size - common);
}

/** An application link specific enough to identify one opportunity. */
export function linkKey(url: string): string | null {
  try {
    const u = new URL(url.startsWith("www.") ? "https://" + url : url);
    for (const p of [...u.searchParams.keys()]) if (/^(utm_|fbclid|igsh|mibextid)/.test(p)) u.searchParams.delete(p);
    const path = u.pathname.replace(/\/+$/, "");
    if (!path && !u.search) return null;
    if (/(^|\.)(whatsapp\.com|t\.me|facebook\.com|instagram\.com|linktr\.ee)$/.test(u.hostname)) return null;
    return u.hostname.replace(/^www\./, "") + path + u.search;
  } catch {
    return null;
  }
}
