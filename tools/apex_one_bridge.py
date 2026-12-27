"""Adapter: one opportunity -> an APEX ONE editorial guide PDF plus APEX ONE's own QA.

Runs inside an isolated copy of APEX ONE (PYTHONPATH); nothing in APEX ONE is changed. Reads JSON
{"facts": {...}, "out": dir} on stdin and prints one JSON result. All opportunity text is escaped: it is data.
"""

import json
import re
import sys
from html import escape
from pathlib import Path

from apex_one.document.editorial.candidate import build_candidate


def text(value: str, *classes: str, tag: str = "p") -> dict:
    return {"type": "text", "tag": tag, "classes": list(classes), "html": escape(value)}


def chunks(lines: list[str], budget: int = 1100) -> list[list[str]]:
    """Rough page breaks. APEX ONE's geometry check is what proves a page actually fits."""
    pages, page, used = [], [], 0
    for line in lines:
        if page and used + len(line) > budget:
            pages.append(page)
            page, used = [], 0
        page.append(line)
        used += len(line) + 60
    return pages + ([page] if page else [])


def guide(f: dict) -> dict:
    title = f["title"]
    pages = [{
        "label": "01 Cover", "variant": "cover-page", "blocks": [
            text("APEX DISCOVER · OPPORTUNITY BRIEF", "cover-eyebrow", tag="div"),
            text(title, "cover-subtitle", tag="div"),
            text(f["categoryLabel"], "micro", tag="div"),
        ],
    }]
    facts = [{"label": escape(k), "value": escape(v)} for k, v in f["facts"] if v]
    link = []
    if f.get("link"):
        url = escape(f["link"])
        link = [{"type": "text", "tag": "p", "classes": ["body", "ltr", "latin"],
                 "html": f'<a href="{url}" style="overflow-wrap:anywhere">{url}</a>'}]
    first = [{"type": "kicker", "text": "QUICK FACTS"}, {"type": "title", "html": "أهم المعلومات"}]
    if facts:
        columns = f"grid-template-columns:repeat({min(len(facts), 2)},minmax(0,1fr))"  # no empty cells
        if len(facts) % 2:
            facts[-1]["style"] = "grid-column:1/-1"
        first.append({"type": "facts", "items": facts, "layout": {"root": columns}})
    first += [{"type": "section_bar", "html": "لينك التقديم"}, *link] if link else []
    pages.append({"label": "02 Facts", "variant": "content-page", "blocks": first})
    for n, page in enumerate(chunks(f["details"]), 3):
        pages.append({"label": f"{n:02d} Details", "variant": "content-page", "blocks": [
            {"type": "kicker", "text": "DETAILS"}, {"type": "title", "html": "التفاصيل من الإعلان"},
            *[text(line, "body") for line in page],
        ]})
    pages.append({"label": "Before you apply", "variant": "content-page", "blocks": [
        {"type": "kicker", "text": "BEFORE YOU APPLY"}, {"type": "title", "html": "قبل ما تقدّم"},
        {"type": "checklist", "items": [{"n": str(i), "html": escape(s)} for i, s in enumerate([
            "راجع الشروط من الموقع الرسمي للجهة المقدِّمة", "اتأكد من آخر موعد للتقديم وتوقيته",
            "جهّز المستندات المطلوبة قبل الموعد بوقت", "قدّم من اللينك الرسمي بس"], 1)]},
    ]})
    return {
        "schema_version": 1, "id": f"opportunity-{f['id']}",
        "document": {"title": title, "lang": "ar", "dir": "rtl", "program_name": "APEX Discover",
                     "running_header": "APEX Discover — Opportunity Brief", "stylesheet": None},
        "pages": pages,
    }


def weekly(f: dict) -> dict:
    pages = [{
        "label": "01 Cover", "variant": "cover-page", "blocks": [
            text("APEX DISCOVER · WEEKLY REPORT", "cover-eyebrow", tag="div"),
            text(f["title"], "cover-subtitle", tag="div"),
            text(f"{len(f['items'])} فرص متحقق منها", "micro", tag="div"),
        ],
    }]
    for n, start in enumerate(range(0, len(f["items"]), 3), 2):
        blocks = [{"type": "kicker", "text": "CLOSING SOON"}, {"type": "title", "html": "أقرب المواعيد"}]
        for item in f["items"][start:start + 3]:
            blocks.append({"type": "section_bar", "html": escape(item["title"])})
            blocks.append(text(" · ".join(v for v in ["آخر موعد " + item["deadline"], item["organization"]] if v), "body"))
            if item["link"]:
                url = escape(item["link"])
                blocks.append({"type": "text", "tag": "p", "classes": ["body", "ltr", "latin"],
                               "html": f'<a href="{url}" style="overflow-wrap:anywhere">{url}</a>'})
        pages.append({"label": f"{n:02d} Opportunities", "variant": "content-page", "blocks": blocks})
    return {
        "schema_version": 1, "id": f"weekly-{f['date']}",
        "document": {"title": f["title"], "lang": "ar", "dir": "rtl", "program_name": "APEX Discover",
                     "running_header": "APEX Discover — Weekly Report", "stylesheet": None},
        "pages": pages,
    }


def main() -> None:
    request = json.load(sys.stdin)
    facts, out = request["facts"], Path(request["out"])
    out.mkdir(parents=True, exist_ok=True)
    source = out / "request.yaml"
    source.write_text(json.dumps((weekly if facts.get("kind") == "weekly" else guide)(facts), ensure_ascii=False), encoding="utf-8")  # JSON is valid YAML
    decision = build_candidate(source, out / "candidate", profile_id="A4")
    candidate = out / "candidate"
    info = json.loads((candidate / "candidate.json").read_text(encoding="utf-8"))
    result = {"pages": info.get("page_count"), "error": info.get("error"), "findings": [], "evaluated": [],
              "notEvaluated": {}, "releasable": False, "renderMode": info.get("render_mode"),
              "decision": decision.get("decision") or decision.get("status"), "missing": []}
    report_file = candidate / "editorial_qa.json"
    if not report_file.exists():
        report_file = next((p for p in candidate.glob("*qa*report*.json")), report_file)
    if report_file.exists():
        report = json.loads(report_file.read_text(encoding="utf-8"))
        result["findings"] = [{k: x.get(k) for k in ("severity", "check", "page", "message")} for x in report["findings"]]
        result["evaluated"] = [r["rule"] for r in report["qa"]["rules_evaluated"]]
        result["notEvaluated"] = report["qa"]["rules_not_evaluated"]
    pdf = candidate / "final.pdf"
    if pdf.exists():
        import pymupdf

        with pymupdf.open(str(pdf)) as doc:
            printed = re.sub(r"\s+", "", "".join(page.get_text() for page in doc))
        # values that must survive into the PDF exactly (Latin text and digits extract reliably; Arabic does not)
        result["missing"] = [v for v in request.get("mustAppear", []) if re.sub(r"\s+", "", v) not in printed]
        result["pdf"] = str(pdf)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
