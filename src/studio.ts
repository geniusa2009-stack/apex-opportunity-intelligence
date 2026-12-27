/**
 * Posters: an optional AI background with the real APEX logo and verified facts
 * composed on top, so no model ever draws the logo or the text.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Resvg } from "@resvg/resvg-js";

import type { Row } from "./db.js";

const LOGO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/logo.jpg");

const STYLES: Record<string, { label: string; accent: string; scene: string }> = {
  scholarship: { label: "منحة دراسية", accent: "#f2c14e", scene: "university campus at golden hour, graduation caps in the air, open books" },
  competition: { label: "مسابقة", accent: "#ff7a59", scene: "dynamic abstract trophy, light trails, energetic arena" },
  internship: { label: "تدريب", accent: "#4fd1c5", scene: "modern bright workspace, laptop and city view" },
  fellowship: { label: "زمالة", accent: "#b794f4", scene: "circle of connected glowing nodes, elegant library" },
  exchange: { label: "برنامج تبادل", accent: "#63b3ed", scene: "airplane window over a world map, travel and culture" },
  conference: { label: "مؤتمر", accent: "#f687b3", scene: "large conference stage with soft spotlights, abstract audience" },
  volunteering: { label: "تطوع", accent: "#68d391", scene: "hands planting a young tree, warm sunlight" },
  course: { label: "برنامج تعليمي", accent: "#90cdf4", scene: "floating notebooks and geometric learning shapes" },
  research: { label: "فرصة بحثية", accent: "#81e6d9", scene: "laboratory glassware and molecular structures, scientific light" },
  program: { label: "برنامج", accent: "#a3bffa", scene: "staircase of light leading upward, abstract growth" },
  other: { label: "فرصة", accent: "#c3d0e8", scene: "abstract ascending mountain peaks, clean light" },
};
const style = (category: string) => STYLES[category] ?? STYLES.other!;

export const categoryLabel = (category: string): string => style(category).label;

export const backgroundPrompt = (o: Row): string =>
  `Editorial poster background: ${style(o.category).scene}. Deep royal blue and silver palette, cinematic, premium, ` +
  "plenty of dark negative space. No text, no letters, no numbers, no logos, no flags, no watermarks, no real people's faces.";

const esc = (v: string) => v.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
const clean = (v: string) => v.replace(/\p{Extended_Pictographic}|\uFE0F|\u200D|[*_~`]/gu, "").replace(/\s+/g, " ").trim();

export function wrap(value: string, width: number, lines: number): string[] {
  const out: string[] = [];
  for (const word of clean(value).split(" ")) {
    const last = out[out.length - 1];
    if (last !== undefined && (last + " " + word).length <= width) out[out.length - 1] = last + " " + word;
    else if (out.length < lines) out.push(word.slice(0, width));
    else {
      out[lines - 1] = out[lines - 1]!.slice(0, width - 1) + "…";
      break;
    }
  }
  return out;
}

export function posterSvg(o: Row, background?: { data: Buffer; mime: string }): string {
  const { accent, label } = style(o.category);
  const rtl = /[\u0600-\u06FF]/.test(String(o.title));
  const x = rtl ? 996 : 84;
  // resvg anchors by geometry (not by direction), so right-aligned lines use "end"
  const place = (value: string, y: number, size: number, fill: string, weight = 700) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${rtl ? "end" : "start"}" >${rtl ? "\u202B" + esc(value) + "\u202C" : esc(value)}</text>`;
  const title = wrap(String(o.title), 24, 4);
  const top = 1000 - title.length * 92;
  const deadline = o.deadline ?? o.deadlineText;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1080" height="1350" viewBox="0 0 1080 1350" font-family="Noto Sans Arabic, Noto Sans, Geeza Pro, Helvetica, Arial">
<defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0c3370"/><stop offset="1" stop-color="#050d24"/></linearGradient>
<linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.25" stop-color="#050d24" stop-opacity="0.15"/><stop offset="0.75" stop-color="#050d24" stop-opacity="0.95"/></linearGradient></defs>
<rect width="1080" height="1350" fill="url(#base)"/>
${background
    ? `<image width="1080" height="1350" preserveAspectRatio="xMidYMid slice" xlink:href="data:${background.mime};base64,${background.data.toString("base64")}"/>`
    : `<g fill="none" stroke="#ffffff" stroke-opacity="0.10" stroke-width="3"><path d="M-40 760 L360 210 L620 560 L780 360 L1140 820"/><path d="M-40 880 L360 330 L620 680 L780 480 L1140 940"/></g><circle cx="860" cy="180" r="260" fill="${accent}" fill-opacity="0.14"/>`}
<rect width="1080" height="1350" fill="url(#shade)"/>
<rect x="60" y="60" width="200" height="200" rx="28" fill="#ffffff"/>
<image x="70" y="70" width="180" height="180" xlink:href="data:image/jpeg;base64,${readFileSync(LOGO).toString("base64")}"/>
<rect x="${rtl ? 700 : 84}" y="${top - 170}" width="296" height="70" rx="35" fill="${accent}"/>
<text x="${rtl ? 848 : 232}" y="${top - 122}" font-size="34" font-weight="700" fill="#08142e" text-anchor="middle">${label}</text>
${title.map((line, i) => place(line, top + i * 92, 66, "#ffffff")).join("\n")}
${o.organization ? place(wrap(String(o.organization), 44, 1)[0]!, 1045, 36, "#c3d0e8", 400) : ""}
${deadline ? place("آخر موعد للتقديم", 1125, 34, accent) + place(String(deadline), 1190, 54, "#ffffff") : ""}
<rect x="84" y="1245" width="912" height="3" fill="${accent}"/>
<text x="540" y="1305" font-size="30" fill="#c3d0e8" text-anchor="middle" letter-spacing="4">APEX DISCOVER</text>
</svg>`;
}

export function renderPoster(o: Row, background?: { data: Buffer; mime: string }): Buffer {
  return new Resvg(posterSvg(o, background), { font: { loadSystemFonts: true }, fitTo: { mode: "width", value: 1080 } }).render().asPng();
}

export const imageType = (data: Buffer): "image/png" | "image/jpeg" | null =>
  data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? "image/png" : data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff ? "image/jpeg" : null;
