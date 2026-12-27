"use strict";
let lang = localStorage.getItem("apex-oi-lang") || "ar";
const EN = { new: "New", processing: "Processing", needs_verification: "Needs verification", ready_for_review: "Ready for review", approved: "Approved", scheduled: "Scheduled", published: "Published", rejected: "Rejected", archived: "Archived", awaiting_qr: "Waiting for scan", not_opportunity: "Not an opportunity", running: "Running", web: "Website", failed_count: "failed", fully_funded: "Fully funded", partially_funded: "Partially funded", dm: "Private chat" };
const t = (s) => (lang === "ar" ? window.AR[s] : EN[s]) || s;
let csrf = null, meta = { states: [], categories: [], simulated: false }, events = null;
const root = document.getElementById("root");

/* DOM builder: text is always set as text, never parsed as HTML. */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const btn = (label, onclick, cls) => h("button", { type: "button", class: cls, onclick: guard(async (e) => {
  const el = e.currentTarget;
  el.disabled = true;
  try { await onclick(e); } finally { el.disabled = false; }
}) }, t(label));
const field = (label, control, cls) => h("label", { class: cls }, t(label), control);
const check = (label, control) => h("label", { class: "check" }, control, t(label));
const input = (name, props) => h("input", { name, ...props });
const select = (name, options, value, props) =>
  h("select", { name, ...props }, options.map(([v, l]) => h("option", { value: v, selected: String(v) === String(value ?? "") }, l)));
const opts = (list) => list.map((v) => [v, t(v)]);
const fmt = (v) => (v ? new Date(typeof v === "number" ? v * 1000 : v).toLocaleString(lang === "ar" ? "ar-EG" : "en-GB", { dateStyle: "short", timeStyle: "short" }) : "—");
const mb = (b) => (b / 1048576).toFixed(1) + " MB";
const TONE = { connected: "ok", sent: "ok", approved: "ok", published: "ok", done: "ok", enabled: "ok", needs_verification: "warn", awaiting_qr: "warn", reconnecting: "warn", connecting: "warn", queued: "warn", paused: "warn", unknown: "bad", error: "bad", failed: "bad", rejected: "bad" };
const pill = (value, label) => h("span", { class: "pill " + (TONE[value] || "") }, label ?? t(value));
const card = (title, ...kids) => h("section", { class: "card" }, title && h("h2", null, t(title)), ...kids);
const empty = () => h("p", { class: "muted" }, t("Nothing yet."));
const table = (heads, rows) =>
  rows.length ? h("div", { class: "tablewrap" }, h("table", null, h("thead", null, h("tr", null, heads.map((x) => h("th", null, t(x))))), h("tbody", null, rows.map((r) => h("tr", null, r.map((c) => h("td", null, c))))))) : empty();

function toast(message, bad) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = "show" + (bad ? " bad" : "");
  clearTimeout(el.timer);
  el.timer = setTimeout(() => (el.className = ""), 4000);
}
const guard = (fn) => async (event) => {
  try { await fn(event); } catch (error) { toast(error.message, true); }
};

async function api(path, method = "GET", body) {
  const res = await fetch(path, {
    method,
    headers: method === "GET" ? {} : { "content-type": "application/json", "x-csrf": csrf || "" },
    body: method === "GET" ? undefined : JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "/api/login") { boot(); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
  return data;
}

const values = (form) => Object.fromEntries(new FormData(form));
const dirty = (e) => (e.currentTarget.dataset.dirty = "1");
const form = (onsubmit, ...kids) => h("form", { class: "form", oninput: dirty, onchange: dirty, onsubmit: guard(async (e) => {
  e.preventDefault();
  const el = e.target;
  if (el.dataset.busy) return;
  el.dataset.busy = "1";
  try { await onsubmit(values(el), el); } finally { delete el.dataset.busy; }
}) }, ...kids);
const submit = (label) => h("button", { class: "primary" }, t(label));
const csv = (s) => String(s || "").split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);
const accountOptions = (accounts, filter = () => true) => [["", t("Choose…")], ...accounts.filter(filter).map((a) => [a.id, `${a.label}${a.phone ? " · +" + a.phone : ""}`])];
const primaryOf = (accounts, filter = () => true) => accounts.filter(filter).find((a) => a.primary && a.phone)?.id ?? "";

/* ---------- pages ---------- */
const pages = {};

pages.command = async () => {
  const o = await api("/api/overview");
  const stat = (label, value) => h("div", { class: "card stat" }, h("b", null, value), h("span", null, t(label)));
  const max = Math.max(1, ...o.daily.map((d) => d.n));
  const bars = (rows, label, value) => { const top = Math.max(1, ...rows.map(value)); return rows.length ? rows.map((r) => h("div", { class: "bar" }, h("span", { class: "clip" }, label(r)), h("span", null, (() => { const i = h("i"); i.style.width = (value(r) / top) * 100 + "%"; return i; })()), h("b", null, value(r)))) : empty(); };
  return [
    h("div", { class: "grid" },
      stat("Connected accounts", `${o.accounts.connected}/${o.accounts.total}`), stat("Active sources", `${o.sources.active}/${o.sources.total}`),
      stat("Collected messages", o.messages), stat("Opportunities", o.opportunities), stat("Duplicates prevented", o.duplicatesPrevented),
      stat("Awaiting review", o.awaitingReview), stat("Publishing queue", o.queue), stat("Delivered", o.sent), stat("Failed or uncertain", o.failed)),
    h("div", { class: "two" },
      card("Messages collected per day", o.daily.length ? h("div", { class: "chart" }, o.daily.map((d) => { const i = h("i"); i.style.height = (d.n / max) * 80 + "%"; return h("div", null, String(d.n), i, d.day.slice(5)); })) : empty()),
      card("Categories", bars(o.categories, (r) => t(r.category), (r) => r.n))),
    h("div", { class: "two" },
      card("Source performance", table(["Source", "Messages", "Opportunities"], o.sourcePerformance.map((s) => [s.name, s.messages, s.opportunities]))),
      card("Connection history", table(["Time", "Account", "Status"], o.connections.map((c) => [fmt(c.ts), c.label || "—", pill(c.event)])))),
    h("div", { class: "grid" }, stat("Memory", o.system.rssMB + " MB"), stat("CPU", o.system.cpuPercent + "%"), stat("Storage", mb(o.system.storageBytes)), stat("Uptime", Math.floor(o.system.uptimeSeconds / 3600) + "h " + (Math.floor(o.system.uptimeSeconds / 60) % 60) + "m")),
  ];
};

pages.accounts = async () => {
  const accounts = await api("/api/accounts");
  const post = (a, name) => async () => { await api(`/api/accounts/${a.id}/${name}`, "POST"); render(); };
  return [
    card("Add account", form(async (v) => { await api("/api/accounts", "POST", v); render(); },
      field("Label", input("label", { required: true })), field("Role", select("role", opts(["collect", "publish", "both"]), "collect")), submit("Add account"))),
    h("div", { class: "two" }, accounts.map((a) =>
      card(null,
        h("div", { class: "row between" }, h("h2", null, a.label), h("div", { class: "row" }, a.primary && pill("primary"), pill(a.state))),
        h("p", null, a.phone ? "+" + a.phone : "—", a.name ? " · " + a.name : ""),
        h("p", { class: "muted" }, t("Last activity"), ": ", fmt(a.lastActivity)),
        a.detail && h("p", { class: "muted" }, a.detail),
        a.qr && h("div", null, h("img", { class: "qr", alt: "QR", src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(a.qr) }), h("p", null, t("Scan with WhatsApp → Linked devices → Link a device"))),
        a.replacing && h("p", { class: "muted" }, t("The current number keeps working until the new one connects.")),
        h("div", { class: "row" },
          select("role", opts(["collect", "publish", "both"]), a.role, { onchange: guard(async (e) => { await api(`/api/accounts/${a.id}`, "PATCH", { role: e.target.value }); render(); }) }),
          !a.primary && btn("Make primary", post(a, "primary")),
          btn("Reconnect", post(a, "connect")),
          a.replacing ? btn("Cancel replacement", post(a, "cancel-replace")) : btn("Replace number", post(a, "replace")),
          a.enabled && btn("Disconnect", async () => { if (confirm(t("Disconnect this account?"))) await post(a, "disconnect")(); }),
          btn("Remove", async () => { if (confirm(t("Unlink this device and remove the account? Collected data is kept."))) { await api(`/api/accounts/${a.id}`, "DELETE", { confirm: "remove" }); render(); } }, "danger"))))),
  ];
};

pages.sources = async () => {
  const [sources, accounts] = await Promise.all([api("/api/sources"), api("/api/accounts")]);
  const valueBox = h("div");
  const setValue = guard(async () => {
    const type = typeSelect.value, account = accountSelect.value;
    if (type === "group") {
      const found = account ? await api(`/api/accounts/${account}/discover`) : { groups: [] };
      valueBox.replaceChildren(field("Group", select("value", [["", t("Choose…")], ...found.groups.map((g) => [g.id, g.name])], "", { required: true })));
    } else valueBox.replaceChildren(field(type === "channel" ? "Channel link" : "Phone number with country code", input("value", { required: true, dir: "ltr" })));
  });
  const accountSelect = select("accountId", accountOptions(accounts, (a) => a.role !== "publish"), primaryOf(accounts, (a) => a.role !== "publish"), { required: true, onchange: setValue });
  const typeSelect = select("type", opts(["channel", "group", "dm"]), "channel", { onchange: setValue });
  setValue();
  const patch = async (s, body) => { await api(`/api/sources/${s.id}`, "PATCH", body); render(); };
  const filters = (s) => openDialog("Filters", form(async (v) => { await patch(s, v); closeDialog(); },
    field("Name", input("name", { value: s.name })), field("Keywords (comma separated)", input("keywords", { value: s.keywords })),
    field("Languages (ar, en)", input("languages", { value: s.languages })), field("Categories (comma separated)", input("categories", { value: s.categories })), submit("Save")));
  return [
    card("Add source", form(async (v) => { await api("/api/sources", "POST", v); toast(t("Saved")); render(); },
      field("Account", accountSelect), field("Type", typeSelect), valueBox, field("Name (optional)", input("name")), submit("Add")),
      h("p", { class: "muted" }, t("Adding a number never messages that person."))),
    card("Collection Sources", table(["Name", "Type", "Account", "Status", "Last collection", "Messages", "Opportunities", "Actions"], sources.map((s) => [
      h("div", null, h("b", null, s.name), h("div", { class: "muted", dir: "ltr" }, s.jid), s.lastError && h("div", { class: "pill warn" }, s.lastError + (s.retries ? ` (×${s.retries})` : ""))),
      t(s.type), s.account || "—", pill(s.enabled ? "enabled" : "disabled"), fmt(s.lastAt), s.messages, s.opportunities,
      h("div", { class: "row" }, btn(s.enabled ? "Disable" : "Enable", () => patch(s, { enabled: !s.enabled })), btn("Filters", () => filters(s)),
        s.accountId && btn(s.type === "channel" ? "Fetch recent posts" : "Request older messages", async () => { const r = await api(`/api/sources/${s.id}/import`, "POST"); toast(r.requested ? t("Requested from your phone; messages arrive if it answers.") : `${t("Fetched")}: ${r.fetched}`); render(); }),
        btn("Remove", async () => { if (confirm(t("Remove this source? Collected data is kept."))) { await api(`/api/sources/${s.id}`, "DELETE"); render(); } }, "danger")),
    ]))),
  ];
};

let discoverAccount = "";
pages.groups = async () => {
  const accounts = await api("/api/accounts");
  discoverAccount = discoverAccount || primaryOf(accounts);
  const out = h("div");
  const load = async () => {
    if (!discoverAccount) return;
    const found = await api(`/api/accounts/${discoverAccount}/discover`);
    const add = (g) => btn("Collect from this", async () => { await api("/api/sources", "POST", { accountId: discoverAccount, type: "group", value: g.id }); toast(t("Saved")); });
    out.replaceChildren(
      card("Member groups", found.error ? h("p", { class: "muted" }, found.error) : table(["Name", "Source", "Actions"], found.groups.map((g) => [g.name, h("span", { dir: "ltr" }, g.id), add(g)]))),
      card("Chats seen by this account", table(["Name", "Source"], found.chats.map((c) => [c.name || "—", h("span", { dir: "ltr" }, c.id)]))));
  };
  await load();
  return [
    card("Choose an account", h("div", { class: "row" }, select("account", accountOptions(accounts), discoverAccount, { onchange: guard(async (e) => { discoverAccount = e.target.value; await load(); }) }), btn("Load", load)),
      h("p", { class: "muted" }, t("WhatsApp gives linked devices no list of followed channels; add a channel by its link in Collection Sources."))),
    out,
  ];
};

pages.contacts = async () => {
  const contacts = await api("/api/contacts");
  return [card("Contacts", h("p", { class: "muted" }, t("Only contacts synced to this linked device appear. Message history is deliberately not downloaded.")),
    table(["Name", "Source", "Account"], contacts.map((c) => [c.name || "—", h("span", { dir: "ltr" }, c.jid), c.account])))];
};

pages.intelligence = async () => {
  const messages = await api("/api/messages");
  return [
    h("div", { class: "flow" }, ["Collect", "Detect", "Extract", "Deduplicate", "Verify", "Review", "Publish"].flatMap((s, i) => [i ? h("em", null, "→") : null, h("span", null, t(s))])),
    card("Collected messages", h("div", { class: "row" }, btn("Reprocess skipped messages", async () => { await api("/api/messages/reprocess", "POST"); render(); })),
      table(["Time", "Source", "Path", "Text", "Result"], messages.map((m) => [fmt(m.ts), m.source, t(m.via), h("div", { class: "clip", dir: "auto" }, m.text), pill(m.processed)]))),
  ];
};

const filtersState = { library: { q: "", category: "", state: "", sort: "" }, review: { q: "", category: "", state: "needs_verification,ready_for_review", sort: "" } };
const selected = new Set();
async function listing(kind) {
  const f = filtersState[kind];
  const out = h("div");
  const load = guard(async () => {
    const rows = await api("/api/opportunities?" + new URLSearchParams(f));
    out.replaceChildren(rows.length ? h("div", { class: "opps" }, rows.map((o) =>
      h("article", { class: "card opp", tabIndex: 0, onclick: guard(() => openOpportunity(o.id)), onkeydown: guard((e) => { if (e.key === "Enter") return openOpportunity(o.id); }) },
        h("div", { class: "row between" }, h("div", { class: "row" }, kind === "review" && h("input", { type: "checkbox", "aria-label": "select", checked: selected.has(o.id), onclick: (e) => e.stopPropagation(), onchange: (e) => (e.target.checked ? selected.add(o.id) : selected.delete(o.id)) }), pill(o.category)), pill(o.state)),
        h("h3", { dir: "auto" }, o.title),
        h("p", { class: "muted" }, t("Deadline"), ": ", h("bdi", null, o.deadline || o.deadlineText || t("not stated"))),
        h("p", { class: "muted" }, o.sourceName, " · ", t("Confidence"), " ", Math.round(o.confidence * 100), "%", o.copies > 1 ? ` · ×${o.copies}` : "", o.similar ? ` · ⚠ ${t("Possible duplicate")}` : "", o.hasImage ? " · 🖼" : "")))) : empty());
  });
  const change = (key) => (e) => { f[key] = e.target.value; load(); };
  await load();
  const bar = h("div", { class: "card row" },
    h("input", { type: "search", placeholder: t("Search"), value: f.q, oninput: change("q") }),
    select("category", [["", t("All categories")], ...opts(meta.categories)], f.category, { onchange: change("category") }),
    kind === "library" && select("state", [["", t("All states")], ...opts(meta.states)], f.state, { onchange: change("state") }),
    select("sort", [["", t("Newest")], ["deadline", t("Deadline")], ["confidence", t("Confidence")]], f.sort, { onchange: change("sort") }),
    kind === "review" && ["approved", "rejected", "archived"].map((state, i) => btn(["Approve", "Reject", "Archive"][i], async () => {
      if (!selected.size) return;
      const r = await api("/api/opportunities/bulk", "POST", { ids: [...selected], state });
      selected.clear(); toast(`${r.updated} · ${t(state)}`); render();
    })));
  return [bar, out];
}
pages.library = () => listing("library");
pages.review = () => listing("review");

async function openOpportunity(id) {
  const o = await api(`/api/opportunities/${id}`);
  const again = async () => { await openOpportunity(id); render(); };
  const state = (s) => async () => { await api(`/api/opportunities/${id}/state`, "POST", { state: s }); await again(); };
  const text = (name, label) => field(label, input(name, { value: o[name] ?? "", placeholder: t("not stated"), dir: "auto" }));
  openDialog(`#${o.id}`, h("div", null,
    h("div", { class: "row" }, pill(o.state), pill(o.category), pill(o.verification === "verified" ? "approved" : "needs_verification", t(o.verification === "verified" ? "Verified" : "Unverified")), h("span", { class: "muted" }, `${t("Extraction")}: ${o.method} · ${Math.round(o.confidence * 100)}%`)),
    o.verification !== "verified" && h("p", { class: "muted" }, t("Extracted automatically; not independently verified.")),
    o.hasImage && h("p", null, h("img", { class: "preview", src: `/media/${o.messageRef}`, alt: "" })),
    o.hasFile && !o.hasImage && h("p", null, h("a", { href: `/media/${o.messageRef}` }, t("Download attachment"))),
    o.suggestions.map((s) => h("div", { class: "card" },
      h("b", null, t("Possible duplicate"), ` #${s.otherId}: `), h("bdi", null, s.title), h("p", { class: "muted", dir: "auto" }, `${s.method === "ai" ? "AI" : t("Matching fields")}: ${s.reason || ""}`),
      h("div", { class: "row" },
        btn("Merge", async () => { await api("/api/opportunities/merge", "POST", { into: s.otherId, from: id }); closeDialog(); render(); }),
        btn("Not a duplicate", async () => { await api(`/api/opportunities/${id}/not-duplicate`, "POST", { other: s.otherId }); await again(); })))),
    h("h2", null, t("Original message"), " · ", o.sourceName, " · ", fmt(o.originalAt)),
    h("div", { class: "original" }, o.originalText),
    h("p"),
    form(async (v) => { v.countries = csv(v.countries); v.links = String(v.links).split(/\s+/).filter(Boolean); for (const k of ["organization", "deadline", "ages", "eligibility", "funding", "fees", "summary", "fundingType"]) if (v[k] === "") v[k] = null; await api(`/api/opportunities/${id}`, "PATCH", v); toast(t("Saved")); await again(); },
      field("Title", input("title", { value: o.title, required: true, dir: "auto" }), "wide"),
      field("Category", select("category", opts(meta.categories), o.category)),
      field("Language", select("language", [["ar", "ar"], ["en", "en"], ["mixed", "mixed"]], o.language)),
      text("organization", "Organization"), field("Deadline", input("deadline", { type: "date", value: o.deadline ?? "" })),
      text("ages", "Ages"), field("Countries", input("countries", { value: o.countries.join(", "), dir: "auto" })),
      field("Funding type", select("fundingType", [["", t("not stated")], ...opts(["fully_funded", "partially_funded", "paid", "free"])], o.fundingType)),
      text("funding", "Funding"), text("fees", "Fees"),
      field("Eligibility", h("textarea", { name: "eligibility", value: o.eligibility ?? "", dir: "auto" }), "wide"),
      field("Application links", h("textarea", { name: "links", value: o.links.join("\n"), dir: "ltr" }), "wide"),
      field("Summary (generated)", h("textarea", { name: "summary", value: o.summary ?? "", dir: "auto" }), "wide"),
      submit("Save")),
    h("p"),
    h("div", { class: "row" }, btn("Approve", state("approved"), "primary"), btn("Reject", state("rejected"), "danger"), btn("Archive", state("archived")),
      btn("Check official source", async () => {
        const c = await api(`/api/opportunities/${id}/check`, "POST");
        const link = { ok: "The official page answers.", broken: "The official page is gone (404/410).", restricted: "The site refused the check; this does not prove the link is wrong.", temporary: "The site failed for now; try again later.", unchecked: "The page could not be read; open it yourself.", none: "There is no official link." }[c.kind];
        const lines = [t(link) + (c.status ? ` (HTTP ${c.status})` : "")];
        if (c.deadlineOnPage !== null) lines.push(t(c.deadlineOnPage ? "The deadline appears on the official page." : "The deadline was NOT found on the official page."));
        if (c.titleWords) lines.push(`${t("Title words found on the page")}: ${c.titleWords.found}/${c.titleWords.of}`);
        lines.push(t("Open the page and confirm before marking it verified."));
        window.alert(lines.join("\n"));
      }),
      btn(o.verification === "verified" ? "Mark unverified" : "Mark verified", async () => { await api(`/api/opportunities/${id}/verify`, "POST", { verified: o.verification !== "verified" }); await again(); }),
      (() => { const target = input("into", { type: "number", min: 1, placeholder: t("Merge into #") }); return h("span", { class: "row" }, target, btn("Merge", async () => { await api("/api/opportunities/merge", "POST", { into: target.value, from: id }); closeDialog(); render(); })); })()),
    o.attributions.length > 1 && card("Also seen in", table(["Source", "Time", "Result"], o.attributions.map((a) => [a.source, fmt(a.ts), a.match]))),
    card("History", table(["Time", "Actor", "Action", "Detail"], o.history.map((x) => [fmt(x.ts), x.actor, x.action, x.detail || ""])))));
}

// the next 30 days: what is queued to go out, and which deadlines close
function calendar(jobs, opportunities) {
  const day = (d) => new Date(d).toLocaleDateString("en-CA");
  const start = day(Date.now()), end = day(Date.now() + 30 * 86400000);
  const rows = [
    ...jobs.filter((j) => ["queued", "paused"].includes(j.status)).map((j) => [day(j.scheduledAt ?? j.scheduled_at), "Post", `#${j.opportunityId ?? j.opportunity_id} ${j.destination ?? ""}`, pill(j.status)]),
    ...opportunities.filter((o) => o.deadline).map((o) => [o.deadline, "Deadline", `#${o.id} ${o.title.slice(0, 80)}`, pill(o.verification === "verified" ? "approved" : "needs_verification", t(o.verification === "verified" ? "Verified" : "Unverified"))]),
  ].filter(([d]) => d >= start && d <= end).sort((a, b) => a[0].localeCompare(b[0]));
  return card("Publishing calendar", rows.length ? table(["Day", "Type", "Opportunity", "Status"], rows.map(([d, type, what, state]) => [d, t(type), h("span", { dir: "auto" }, what), state])) : h("p", { class: "muted" }, t("Nothing is scheduled in the next 30 days.")));
}

pages.publishing = async () => {
  const [destinations, jobs, accounts, approved, settings] = await Promise.all([api("/api/destinations"), api("/api/jobs"), api("/api/accounts"), api("/api/opportunities?state=approved,scheduled,published"), api("/api/settings")]);
  const consent = h("div", { class: "wide" });
  const valueBox = h("div");
  const setValue = guard(async () => {
    const type = typeSelect.value, account = accountSelect.value;
    consent.replaceChildren(...(type === "contact" ? [check("This contact agreed to receive posts", input("consent", { type: "checkbox" })), field("How and when they agreed", input("consentNote"))] : []));
    if (type === "group") {
      const found = account ? await api(`/api/accounts/${account}/discover`) : { groups: [] };
      const groups = found.groups.sort((a, b) => a.name.localeCompare(b.name));
      valueBox.replaceChildren(field("Group", select("value", [["", t("Choose…")], ...groups.map((g) => [g.id, g.name])], "", { required: true })));
    } else valueBox.replaceChildren(field(type === "channel" ? "Channel link" : "Phone number with country code", input("value", { required: true, dir: "ltr" })));
  });
  const accountSelect = select("accountId", accountOptions(accounts, (a) => a.role !== "collect"), primaryOf(accounts, (a) => a.role !== "collect"), { required: true, onchange: setValue });
  const typeSelect = select("type", opts(["group", "channel", "contact"]), "group", { onchange: setValue });
  setValue();
  const bodyBox = h("textarea", { name: "body", dir: "auto", rows: 12, required: true });
  const picture = h("div");
  const previewLang = select("lang", [["ar", "العربية"], ["en", "English"]], "ar", { onchange: guard(() => preview()) });
  const opportunity = select("opportunityId", [["", t("Choose…")], ...approved.map((o) => [o.id, `#${o.id} ${o.title.slice(0, 70)}`])], "", { required: true, onchange: guard(() => preview()) });
  async function preview() {
    const id = opportunity.value;
    if (!id) return;
    bodyBox.value = (await api(`/api/opportunities/${id}/preview?lang=${previewLang.value}`)).body;
    const found = approved.find((o) => String(o.id) === id);
    picture.replaceChildren(...(found.hasImage ? [h("img", { class: "preview", src: `/media/${found.messageRef}`, alt: "" })] : []));
  }
  const picks = destinations.filter((d) => d.enabled && !d.optedOut).map((d) => check(`${d.name}${d.category ? " · " + d.category : ""}`, input("dest", { type: "checkbox", value: d.id })));
  const jobAction = (j, name, label) => btn(label, async () => {
    let confirmDuplicateRisk = false;
    if (name === "retry" && j.status === "unknown") { confirmDuplicateRisk = confirm(t("Delivery is uncertain. Confirm that the message did NOT arrive.")); if (!confirmDuplicateRisk) return; }
    await api(`/api/jobs/${j.id}/${name}`, "POST", { confirmDuplicateRisk }); render();
  });
  return [
    h("div", { class: "card row between" }, h("b", null, t(settings.emergencyStop ? "Publishing is stopped" : "Publishing is live")),
      btn(settings.emergencyStop ? "Release stop" : "Emergency stop", async () => { await api("/api/emergency-stop", "POST", { stop: !settings.emergencyStop }); render(); }, settings.emergencyStop ? "primary" : "stop")),
    calendar(jobs, approved),
    card("Publish an approved opportunity",
      !approved.length && h("p", { class: "pill warn" }, t("No approved opportunity yet: approve one in the Review Center.")),
      form(async (v, el) => {
      const destinationIds = [...el.querySelectorAll("input[name=dest]:checked")].map((x) => Number(x.value));
      if (!destinationIds.length || !confirm(t("Queue this message to the selected destinations?"))) return;
      const results = await api("/api/publish", "POST", { opportunityId: v.opportunityId, destinationIds, body: v.body, image: el.elements.image.checked, scheduledAt: v.scheduledAt ? new Date(v.scheduledAt).toISOString() : null, confirm: true });
      const errors = results.filter((r) => r.error);
      toast(errors.length ? errors.map((r) => r.error).join(" · ") : t("Queued"), errors.length > 0); render();
    },
      field("Opportunity", opportunity, "wide"), field("Language", previewLang), field("Schedule (optional)", input("scheduledAt", { type: "datetime-local" })),
      h("div", { class: "row wide" }, picks.length ? picks : empty()), field("Message preview", bodyBox, "wide"), h("div", { class: "wide" }, picture),
      check("Attach image (studio poster if made)", input("image", { type: "checkbox", checked: true })), submit("Review and publish"))),
    card("Queue and results", table(["Opportunity", "Destination", "Account", "Scheduled", "Status", "Attempts", "Actions"], jobs.map((j) => [
      h("div", { class: "clip", dir: "auto" }, j.title || "#" + j.opportunityId), j.destination || "—", j.account || "—", fmt(j.scheduledAt),
      h("div", null, pill(j.status), j.error && h("div", { class: "muted" }, j.error)), j.attempts,
      h("div", { class: "row" }, j.status === "queued" && jobAction(j, "pause", "Pause"), j.status === "paused" && jobAction(j, "resume", "Resume"), ["queued", "paused", "failed", "unknown"].includes(j.status) && jobAction(j, "cancel", "Cancel"), ["failed", "unknown"].includes(j.status) && jobAction(j, "retry", "Retry")),
    ]))),
    card("Destinations",
      !accounts.some((a) => a.role !== "collect") && h("p", null,
        h("span", { class: "pill warn" }, t("No account is allowed to publish: change its role to “Collect and publish” in WhatsApp Accounts.")), " ",
        h("a", { href: "#/accounts" }, t("WhatsApp Accounts"))),
      form(async (v, el) => { v.consent = el.elements.consent?.checked || false; await api("/api/destinations", "POST", v); render(); },
        field("Account", accountSelect), field("Type", typeSelect), valueBox, field("Name (optional)", input("name")),
        field("Category", input("category")), field("Language", select("language", [["ar", "العربية"], ["en", "English"]], "ar")), consent, submit("Add destination")),
      table(["Name", "Type", "Category", "Account", "Status", "Actions"], destinations.map((d) => [d.name, t(d.type), d.category || "—", d.account || "—",
        d.optedOut ? pill("failed", t("opted out")) : pill(d.enabled ? "enabled" : "disabled"),
        h("div", { class: "row" }, btn(d.enabled ? "Disable" : "Enable", async () => { await api(`/api/destinations/${d.id}`, "PATCH", { enabled: !d.enabled }); render(); }),
          d.type === "contact" && !d.optedOut && btn("Mark opted out", async () => { await api(`/api/destinations/${d.id}`, "PATCH", { optedOut: true }); render(); }),
          btn("Remove", async () => { if (confirm(t("Remove this destination?"))) { await api(`/api/destinations/${d.id}`, "DELETE"); render(); } }, "danger"))]))),
  ];
};

pages.web = async () => {
  const sources = await api("/api/web");
  const fields = (s) => [
    field("Name (optional)", input("name", { value: s.name || "" })),
    field("Website address", input("url", { value: s.url || "", required: true, dir: "ltr", placeholder: "https://" })),
    field("Listing page (optional)", input("listingUrl", { value: s.listing_url || "", dir: "ltr" })),
    field("Method", select("method", [["auto", t("Automatic")], ["feed", "RSS / Atom"], ["sitemap", "Sitemap"], ["listing", t("Listing page")], ["page", t("Single page")]], s.method || "auto")),
    field("Every (minutes)", input("frequency", { type: "number", min: 60, value: s.frequency_minutes || 360 })),
    field("Max pages per cycle", input("maxPages", { type: "number", min: 1, max: 30, value: s.max_pages || 10 })),
    field("Categories", input("categories", { value: s.categories || "", dir: "ltr", placeholder: "scholarship, competition" })),
    field("Countries", input("countries", { value: s.countries || "", dir: "ltr", placeholder: "Egypt" })),
    field("Languages", input("languages", { value: s.languages || "", dir: "ltr", placeholder: "ar, en" })),
    field("Required keywords", input("keywords", { value: s.keywords || "" })),
    field("Excluded keywords", input("excluded", { value: s.excluded || "" })),
    check("Discover new opportunities", input("discoverNew", { type: "checkbox", checked: s.discover_new !== 0 })),
    check("Watch for changes", input("monitorUpdates", { type: "checkbox", checked: s.monitor_updates !== 0 })),
  ];
  const body = (v, el) => ({ ...v, discoverNew: el.elements.discoverNew.checked, monitorUpdates: el.elements.monitorUpdates.checked });
  const show = (title, content) => openDialog(title, content);
  return [
    card("Add website", form(async (v, el) => { await api("/api/web", "POST", body(v, el)); toast(t("Saved")); render(); }, ...fields({}), submit("Add website"))),
    ...sources.map((s) => card(null,
      h("h2", { dir: "auto" }, s.name), h("p", { class: "muted", dir: "ltr" }, s.url),
      h("p", null, pill(s.enabled ? "enabled" : "paused"), " ", `${t("Collected")}: ${s.collected} · ${t("Method")}: ${s.last_method || s.method} · ${t("Last run")}: ${fmt(s.last_run)} · ${t("Next run")}: ${s.enabled ? fmt(s.next_run) : "—"}`),
      s.last_error && h("p", null, h("span", { class: "pill bad" }, s.last_error)),
      h("div", { class: "row" },
        btn("Test connection", async () => { const r = await api(`/api/web/${s.id}/test`, "POST"); toast(`OK · ${r.method} · ${r.found} ${t("links")}`); }),
        btn("Preview", async () => {
          const r = await api(`/api/web/${s.id}/preview`, "POST");
          show("Preview", table(["Title", "Deadline", "Official link", "Result"], r.items.map((i) => [h("a", { href: i.url, target: "_blank", rel: "noreferrer noopener", dir: "auto" }, i.title || i.url), i.deadline || "—", i.officialLink ? h("a", { href: i.officialLink, target: "_blank", rel: "noreferrer noopener" }, new window.URL(i.officialLink).hostname) : "—", t(i.verdict)])));
        }),
        btn("Collect now", async () => { const r = await api(`/api/web/${s.id}/collect`, "POST"); toast(`${r.added} ${t("new")} · ${r.updated} ${t("changed")} · ${r.skipped} ${t("skipped")} · ${r.failed} ${t("failed_count")}`); render(); }, "primary"),
        btn("Edit", () => show("Edit", form(async (v, el) => { await api(`/api/web/${s.id}`, "PATCH", body(v, el)); closeDialog(); render(); }, ...fields(s), submit("Save")))),
        btn(s.enabled ? "Pause" : "Resume", async () => { await api(`/api/web/${s.id}`, "PATCH", { enabled: !s.enabled }); render(); }),
        btn("Extraction log", async () => { const d = await api(`/api/web/${s.id}`); show("Extraction log", h("div", null, table(["Time", "Detail"], d.logs.map((l) => [fmt(l.ts), h("div", { dir: "ltr" }, l.message)])), table(["Title", "Result", "Deadline"], d.items.map((i) => [h("a", { href: i.url, target: "_blank", rel: "noreferrer noopener", dir: "auto" }, i.title || i.url), i.status, i.deadline || "—"])))); }),
        btn("Remove", async () => { if (confirm(t("Remove this website? Collected opportunities stay."))) { await api(`/api/web/${s.id}`, "DELETE"); render(); } }, "danger")))),
  ];
};

pages.studio = async () => {
  const [s, settings] = await Promise.all([api("/api/studio"), api("/api/settings")]);
  const generate = (id, kind) => async () => { await api(`/api/studio/${id}/generate`, "POST", { kind }); toast(t("Queued")); render(); };
  const upload = (id) => input("file", { type: "file", accept: "image/png,image/jpeg", onchange: guard(async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1048576) throw new Error(t("Use a PNG or JPEG image up to 5 MB"));
    const data = await new Promise((done) => { const r = new window.FileReader(); r.onload = () => done(String(r.result).split(",")[1]); r.readAsDataURL(file); });
    await api(`/api/studio/${id}/upload`, "POST", { data });
    render();
  }) });
  return [
    card("Cloudflare Workers AI (free plan)",
      h("p", null, pill(s.connected ? "connected" : "disabled", t(s.connected ? "Connected" : "Not connected")), " ",
        s.pausedUntil && pill("paused", `${t("Free allowance used up; resumes")} ${fmt(s.pausedUntil)}`)),
      h("p", { class: "muted" }, `${t("Today")}: ${s.today.write} ${t("texts")} · ${s.today.poster} ${t("images")}`),
      form(async (v) => { await api("/api/studio/cloudflare", "POST", v); toast(t("Connected")); render(); },
        field("Account ID", input("accountId", { dir: "ltr", value: settings.cfAccountId })), field("API token", input("token", { type: "password", autocomplete: "off", dir: "ltr" })), submit("Test and save")),
      s.connected && h("div", { class: "row" }, btn("Disconnect", async () => { await api("/api/studio/cloudflare", "DELETE"); render(); }, "danger"))),
    card("ChatGPT Images",
      h("p", null, pill("warn", t("Automatic generation is not available"))),
      h("p", { class: "muted" }, t("OpenAI does not offer image generation to other apps through a ChatGPT subscription. Copy the prompt, create the image in ChatGPT yourself, then upload it here."))),
    s.guides && card("Weekly report",
      h("p", { class: "muted" }, t("Verified opportunities closing within 45 days, as an APEX ONE PDF.")),
      h("div", { class: "row" },
        s.weekly?.status !== "building" && btn("Build weekly report", async () => { await api("/api/studio/0/guide", "POST"); toast(t("Building the guide")); render(); }),
        s.weekly && pill(s.weekly.status === "failed" ? "failed" : s.weekly.status === "building" ? "running" : s.weekly.status === "approved" ? "approved" : "needs_verification",
          t({ building: "running", ready: "Guide awaiting approval", approved: "Guide approved", failed: "Guide failed" }[s.weekly.status])),
        s.weekly?.status === "ready" && !s.weekly.checks.some((c) => c.severity === "error") && btn("Approve guide", async () => { await api("/api/studio/0/guide/approve", "POST"); render(); }),
        (s.weekly?.status === "ready" || s.weekly?.status === "approved") && h("a", { href: "/doc/0" }, `${t("Download PDF")} (${s.weekly.pages} ${t("pages")})`)),
      s.weekly?.error && h("p", null, h("span", { class: "pill bad" }, s.weekly.error)),
      s.weekly?.checks.length > 0 && h("ul", { class: "muted" }, s.weekly.checks.map((c) => h("li", { dir: "auto" }, h("span", { class: c.severity === "error" ? "pill bad" : "pill warn" }, t(c.severity === "error" ? "Error" : "Warning")), " ", c.message)))),
    card("Brand voice", form(async (v, el) => { await api("/api/settings", "PATCH", { brandVoice: v.brandVoice, autoPrepare: el.elements.autoPrepare.checked }); toast(t("Saved")); render(); },
      field("Writing instructions", h("textarea", { name: "brandVoice", rows: 5, value: settings.brandVoice, dir: "auto" }), "wide"),
      check("Prepare a post and image for every new opportunity", input("autoPrepare", { type: "checkbox", checked: settings.autoPrepare })), submit("Save"))),
    ...s.items.map((o) => card(null,
      h("h2", { dir: "auto" }, `#${o.id} ${o.title.slice(0, 90)}`),
      h("div", { class: "row" }, pill(o.state),
        btn("Write with AI", generate(o.id, "write")), btn("Create image", generate(o.id, "poster")),
        btn("Copy image prompt", async () => { await window.navigator.clipboard.writeText((await api(`/api/studio/${o.id}/prompt`)).prompt); toast(t("Copied")); }),
        h("label", { class: "check" }, t("Replace image"), upload(o.id))),
      o.poster && h("div", null, h("img", { class: "preview", src: `/poster/${o.id}?v=${Date.now()}`, alt: "" }), h("p", null, h("a", { href: `/poster/${o.id}`, download: `apex-${o.id}.png` }, t("Download")))),
      s.guides && h("div", { class: "row" },
        o.guide?.status !== "building" && btn("Build PDF guide", async () => { await api(`/api/studio/${o.id}/guide`, "POST"); toast(t("Building the guide")); render(); }),
        o.guide && pill(o.guide.status === "failed" ? "failed" : o.guide.status === "building" ? "running" : o.guide.status === "approved" ? "approved" : "needs_verification",
          t({ building: "running", ready: "Guide awaiting approval", approved: "Guide approved", failed: "Guide failed" }[o.guide.status])),
        o.guide?.status === "ready" && !o.guide.checks.some((c) => c.severity === "error") && btn("Approve guide", async () => { await api(`/api/studio/${o.id}/guide/approve`, "POST"); render(); }),
        (o.guide?.status === "ready" || o.guide?.status === "approved") && h("a", { href: `/doc/${o.id}` }, `${t("Download PDF")} (${o.guide.pages} ${t("pages")})`)),
      o.guide?.error && h("p", null, h("span", { class: "pill bad" }, o.guide.error)),
      o.guide?.checks.length > 0 && h("ul", { class: "muted" }, o.guide.checks.map((c) => h("li", { dir: "auto" }, h("span", { class: c.severity === "error" ? "pill bad" : "pill warn" }, t(c.severity === "error" ? "Error" : "Warning")), " ", c.message))),
      o.draft && form(async (v) => { await api(`/api/studio/${o.id}/draft`, "POST", { body: v.body }); toast(t("Saved")); render(); },
        o.draft.warnings.length > 0 && h("p", { class: "wide" }, h("span", { class: "pill bad" }, `${t("Not found in the source, check before publishing")}: ${o.draft.warnings.join(" · ")}`)),
        field("AI draft", h("textarea", { name: "body", rows: 10, value: o.draft.body, dir: "auto" }), "wide"), submit("Save")))),
    card("AI queue", table(["Type", "Opportunity", "Status", "Attempts", "Actions"], s.jobs.map((j) => [
      t(j.kind === "write" ? "Text" : "Image"), "#" + j.opportunityId, h("div", null, pill(j.status, j.status === "done" ? t("Completed") : undefined), j.error && h("div", { class: "muted" }, j.error)), j.attempts,
      j.status === "failed" && btn("Retry", async () => { await api(`/api/studio/jobs/${j.id}/retry`, "POST"); render(); })]))),
  ];
};

pages.rules = async () => {
  const [rules, sources, destinations] = await Promise.all([api("/api/rules"), api("/api/sources"), api("/api/destinations")]);
  const editor = h("div");
  const group = (name, options, chosen = []) => h("div", { class: "row" }, options.map(([v, l]) => check(l, input(name, { type: "checkbox", value: v, checked: chosen.map(String).includes(String(v)) }))));
  const picked = (el, name) => [...el.querySelectorAll(`input[name=${name}]:checked`)].map((x) => x.value);
  function read(el) {
    const v = values(el);
    return {
      name: v.name, enabled: el.elements.enabled.checked,
      conditions: { sources: picked(el, "sources").map(Number), categories: picked(el, "categories"), languages: picked(el, "languages"), fundingTypes: picked(el, "fundingTypes"), countries: csv(v.countries), minConfidence: Number(v.minConfidence) / 100 || 0, deadlineWithinDays: Number(v.days) || 0, requireDeadline: el.elements.requireDeadline.checked },
      actions: { setState: v.setState, destinations: picked(el, "destinations").map(Number), delayMinutes: Number(v.delay) || 0, autoPublish: el.elements.autoPublish.checked },
    };
  }
  function edit(rule) {
    const c = rule?.conditions || {}, a = rule?.actions || {};
    const result = h("div", { class: "wide" });
    const f = form(async (_v, el) => { await api("/api/rules", "POST", { id: rule?.id, ...read(el) }); render(); },
      field("Rule name", input("name", { value: rule?.name || "", required: true }), "wide"),
      h("h2", { class: "wide" }, t("When")),
      h("div", { class: "wide" }, t("Sources (none = all)"), group("sources", sources.map((s) => [s.id, s.name]), c.sources)),
      h("div", { class: "wide" }, t("Categories (none = all)"), group("categories", opts(meta.categories), c.categories)),
      h("div", null, t("Languages"), group("languages", [["ar", "ar"], ["en", "en"], ["mixed", "mixed"]], c.languages)),
      h("div", { class: "wide" }, t("Funding types"), group("fundingTypes", opts(["fully_funded", "partially_funded", "paid", "free"]), c.fundingTypes)),
      field("Countries (English names)", input("countries", { value: (c.countries || []).join(", "), dir: "ltr" })),
      field("Minimum confidence", input("minConfidence", { type: "number", min: 0, max: 100, value: Math.round((c.minConfidence || 0) * 100) })),
      field("Deadline within days", input("days", { type: "number", min: 0, value: c.deadlineWithinDays || "" })),
      check("Requires a deadline", input("requireDeadline", { type: "checkbox", checked: c.requireDeadline })),
      h("h2", { class: "wide" }, t("Then")),
      field("Set state", select("setState", [["", t("Keep")], ...opts(["needs_verification", "ready_for_review", "approved", "rejected", "archived"])], a.setState)),
      field("Delay (minutes)", input("delay", { type: "number", min: 0, value: a.delayMinutes || 0 })),
      h("div", { class: "wide" }, t("Auto-publish to"), destinations.length ? group("destinations", destinations.map((d) => [d.id, d.name]), a.destinations) : empty()),
      check("Allow this rule to publish automatically", input("autoPublish", { type: "checkbox", checked: a.autoPublish })),
      check("enabled", input("enabled", { type: "checkbox", checked: rule?.enabled })),
      h("div", { class: "row wide" }, submit("Save"), btn("Dry run", async () => {
        const r = await api("/api/rules/dry-run", "POST", read(f));
        result.replaceChildren(h("p", null, h("b", null, `${r.matched} ${t("matched")} · ${t(r.wouldPublish ? "would publish" : "would not publish")}`)), table(["Title", "Status", "Set state"], r.samples.map((s) => [s.title, t(s.state), t(s.newState)])));
      })), result);
    editor.replaceChildren(card(rule ? "Edit" : "New rule", f));
  }
  return [
    h("div", { class: "flow" }, ["Collect", "Detect", "Extract", "Deduplicate", "Verify", "Review", "Publish"].flatMap((s, i) => [i ? h("em", null, "→") : null, h("span", null, t(s))])),
    card("Automation Rules", h("div", { class: "row" }, btn("New rule", () => edit(null), "primary")), table(["Name", "Status", "Actions"], rules.map((r) => [r.name, pill(r.enabled ? "enabled" : "disabled"),
      h("div", { class: "row" }, btn("Edit", () => edit(r)), btn(r.enabled ? "Pause" : "Resume", async () => { await api("/api/rules", "POST", { ...r, enabled: !r.enabled }); render(); }), btn("Delete", async () => { await api(`/api/rules/${r.id}`, "DELETE"); render(); }, "danger"))]))),
    editor,
  ];
};

pages.audit = async () => {
  const data = await api("/api/audit");
  return [card("Audit trail", table(["Time", "Actor", "Action", "Detail"], data.audit.map((a) => [fmt(a.ts), a.actor, a.action, a.detail]))),
    card("Connections", table(["Time", "Account", "Status", "Detail"], data.connections.map((c) => [fmt(c.ts), c.label || "—", pill(c.event), c.detail || ""])))];
};

pages.health = async () => {
  const s = await api("/api/system");
  const rows = [["Database check", s.integrity], ["Memory", s.rssMB + " MB"], ["CPU", s.cpuPercent + "%"], ["Uptime", s.uptimeSeconds + " s"], ["Storage", mb(s.storageBytes)], ["Media", mb(s.mediaBytes)], ["Free memory", s.freeMemoryMB + " MB"], ["Session key kept in", s.keyStorage], ["Data folder", h("span", { dir: "ltr" }, s.dataDir)], ["Node", s.node], ["Last AI error", s.aiLastError ? `${fmt(s.aiLastError.at)} · ${s.aiLastError.message}` : "—"]];
  return [card("System Health", table(["Name", "Value"], rows.map(([k, v]) => [t(k), v]))),
    card("Source errors", table(["Source", "Detail", "Attempts"], s.errors.map((e) => [e.name, e.last_error, e.retries]))),
    card("Backups", h("div", { class: "row" }, btn("Back up now", async () => { await api("/api/system/backup", "POST"); render(); }, "primary")), table(["Name"], s.backups.map((b) => [h("span", { dir: "ltr" }, b)])))];
};

pages.settings = async () => {
  const s = await api("/api/settings");
  const save = (numbers = [], flags = []) => async (v, el) => {
    for (const n of numbers) v[n] = Number(v[n]);
    for (const f of flags) v[f] = el.elements[f].checked;
    if (v.aiKey === "") delete v.aiKey;
    await api("/api/settings", "PATCH", v); toast(t("Saved")); render();
  };
  const num = (name, label) => field(label, input(name, { type: "number", value: s[name] }));
  const flag = (name, label) => check(label, input(name, { type: "checkbox", checked: s[name] }));
  return [
    card("Appearance", field("Interface language", select("ui", [["ar", "العربية"], ["en", "English"]], lang, { onchange: (e) => setLanguage(e.target.value) }))),
    card("Publishing safety", form(save(["minIntervalSeconds", "maxPerHour", "maxPerDay"], ["manualApproval", "autoPublish"]),
      flag("manualApproval", "Manual approval required"), flag("autoPublish", "Allow automatic publishing"),
      num("minIntervalSeconds", "Seconds between messages"), num("maxPerHour", "Max per hour"), num("maxPerDay", "Max per day"), submit("Save"))),
    card("Collection", form(save(["maxMediaMB", "channelPollMinutes"]), num("maxMediaMB", "Max media size (MB)"), num("channelPollMinutes", "Channel check (minutes)"), submit("Save"))),
    card("AI extraction", form(save(),
      field("Provider", select("aiProvider", [["none", t("Rules only")], ["anthropic", "Anthropic (Claude)"], ["openai", "OpenAI-compatible / Ollama"], ["cloudflare", "Cloudflare Workers AI"]], s.aiProvider)),
      field("Model", input("aiModel", { value: s.aiModel, dir: "ltr" })), field("Base URL", input("aiBaseUrl", { value: s.aiBaseUrl, dir: "ltr" })),
      field("API key", input("aiKey", { type: "password", autocomplete: "off", dir: "ltr" })), submit("Save")),
      h("p", { class: "muted" }, t("Message text is sent to the provider you choose."), " ", s.aiKeySet ? t("A key is saved. Leave empty to keep it.") : ""),
      h("div", { class: "row" }, btn("Test AI (sends one sample post)", async () => { const r = await api("/api/settings/ai-test", "POST"); toast(`OK · ${r.milliseconds} ms · ${r.category} · ${r.deadline}`); }))),
    card("Publishing templates", form(save(), field("Arabic template", h("textarea", { name: "templateAr", rows: 12, value: s.templateAr, dir: "rtl" }), "wide"), field("English template", h("textarea", { name: "templateEn", rows: 12, value: s.templateEn, dir: "ltr" }), "wide"), submit("Save"))),
  ];
};

/* ---------- shell ---------- */
const NAV = [
  [null, [["command", "Command Center"]]],
  ["Collect", [["accounts", "WhatsApp Accounts"], ["sources", "Collection Sources"], ["groups", "Groups and Channels"], ["contacts", "Contacts"], ["web", "Web Sources"]]],
  ["Intelligence", [["intelligence", "Opportunity Intelligence"], ["library", "Opportunity Library"], ["review", "Review Center"], ["studio", "Creative Studio"]]],
  ["Distribute", [["publishing", "Publishing Center"], ["rules", "Automation Rules"]]],
  ["Operate", [["audit", "Activity and Audit Logs"], ["health", "System Health"], ["settings", "Settings"]]],
];
const LIVE = { command: ["accounts", "messages", "opportunities", "publishing", "sources"], accounts: ["accounts"], sources: ["sources", "messages"], intelligence: ["messages", "opportunities"], library: ["opportunities"], review: ["opportunities"], publishing: ["publishing"], studio: ["creative", "opportunities"], web: ["web"] };
const current = () => (pages[location.hash.slice(2)] ? location.hash.slice(2) : "command");
let dialog = null, sequence = 0;

function openDialog(title, content) {
  if (!dialog) { dialog = h("dialog", { onclose: () => { dialog.remove(); dialog = null; } }); document.body.append(dialog); }
  const scroll = dialog.scrollTop;
  dialog.replaceChildren(h("div", null, h("div", { class: "row between" }, h("h1", null, t(title)), btn("Close", closeDialog)), h("p"), content));
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = scroll;
}
const closeDialog = () => dialog?.close();

async function render(soft) {
  const id = current();
  const content = document.querySelector(".content");
  if (!content) return;
  // live updates must not wipe what is being typed or chosen
  if (soft && (dialog || document.querySelector(".content form[data-dirty]") || document.activeElement?.closest?.(".content form"))) return;
  const mine = ++sequence; // only after the check: a skipped refresh must not cancel a running one
  for (const a of document.querySelectorAll("nav a")) a.classList.toggle("on", a.dataset.page === id);
  if (!soft) {
    window.scrollTo(0, 0);
    document.querySelector("nav a.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  document.querySelector("header h1").textContent = t(NAV.flatMap((g) => g[1]).find((p) => p[0] === id)[1]);
  try {
    const nodes = await pages[id]();
    if (mine !== sequence) return;
    content.replaceChildren(...nodes);
  } catch (error) { toast(error.message, true); }
}

function setLanguage(value) {
  lang = value;
  localStorage.setItem("apex-oi-lang", value);
  shell();
}
function applyDirection() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
}

function shell() {
  applyDirection();
  closeDialog();
  root.replaceChildren(
    meta.simulated ? h("div", { class: "banner" }, t("SIMULATED DATA — no WhatsApp connection")) : "",
    h("div", { class: "shell" },
      h("aside", null,
        h("div", { class: "brand" }, h("img", { src: "/logo.jpg", alt: "APEX" }), h("div", null, "APEX DISCOVER", h("small", null, "Opportunity Intelligence"))),
        h("nav", null, NAV.map(([group, items]) => [group && h("div", { class: "navgroup" }, t(group)), items.map(([id, label]) => h("a", { href: "#/" + id, "data-page": id }, t(label)))]))),
      h("main", null,
        h("header", null, h("h1"), h("div", { class: "row" },
          h("button", { onclick: () => setLanguage(lang === "ar" ? "en" : "ar") }, lang === "ar" ? "English" : "العربية"),
          btn("Emergency stop", async () => { await api("/api/emergency-stop", "POST", { stop: true }); toast(t("Publishing is stopped")); render(); }, "danger"),
          btn("Sign out", async () => { await api("/api/logout", "POST"); boot(); }))),
        h("div", { class: "content" }))));
  render();
}

function authScreen(setup, needsCode) {
  const code = needsCode && input("code", { type: "password", required: true, autocomplete: "off", dir: "ltr", "aria-label": t("Setup code") });
  applyDirection();
  const password = input("password", { type: "password", required: true, minLength: setup ? 10 : 1, autocomplete: setup ? "new-password" : "current-password", "aria-label": t("Password") });
  root.replaceChildren(h("div", { class: "auth" }, h("form", { onsubmit: guard(async (e) => {
    e.preventDefault();
    csrf = (await api(setup ? "/api/setup" : "/api/login", "POST", { password: password.value, code: code ? code.value : undefined })).csrf;
    await boot();
  }) },
    h("img", { src: "/logo.jpg", alt: "APEX" }), h("h1", null, t(setup ? "Create administrator password" : "Sign in")),
    code && field("Setup code", code), field("Password", password), setup && h("p", { class: "muted" }, t("At least 10 characters")), submit("Sign in"),
    h("button", { type: "button", onclick: () => { lang = lang === "ar" ? "en" : "ar"; localStorage.setItem("apex-oi-lang", lang); authScreen(setup, needsCode); } }, lang === "ar" ? "English" : "العربية"))));
}

async function boot() {
  const session = await api("/api/session");
  events?.close();
  events = null;
  if (!session.authenticated) return authScreen(session.setup, session.setupCode);
  csrf = session.csrf;
  meta = await api("/api/meta");
  events = new EventSource("/api/events");
  let timer;
  events.onmessage = (e) => {
    const topics = JSON.parse(e.data);
    if ((LIVE[current()] || []).some((x) => topics.includes(x))) { clearTimeout(timer); timer = setTimeout(() => render(true), 250); }
  };
  shell();
}
window.addEventListener("hashchange", () => render());
boot().catch((error) => toast(error.message, true));
