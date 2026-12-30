/**
 * GET /dashboard: full, read-only web view of the user's D-Days.
 * A small static page (inline CSS/JS, CSP-nonced) that fetches GET /dashboard/api/milestones.
 * Both routes sit behind Cloudflare Access and are re-verified in the Worker (src/access.ts).
 *
 * The page script is inside String.raw: no backticks or dollar-brace sequences in it.
 */
import { listCategories, listMilestones } from "./db.ts";
import { toCardSummary, toMilestoneView, type MilestoneView } from "./server.ts";
import { DEFAULT_TIMEZONE, isValidTimeZone } from "./time.ts";
import { UI_THEME_CSS } from "./ui-theme.ts";

export interface DashboardData {
  now_ms: number;
  default_timezone: string;
  categories: string[];
  counts: { total: number; upcoming: number; past: number; archived: number };
  milestones: MilestoneView[];
}

export async function buildDashboardData(
  db: D1Database,
  userId: string,
  defaultTimezone: string | undefined,
  nowMs: number = Date.now(),
): Promise<DashboardData> {
  const rows = await listMilestones(db, userId, { includeArchived: true });
  const milestones = rows.map((r) => toMilestoneView(r, nowMs));
  const card = toCardSummary(milestones);
  return {
    now_ms: nowMs,
    default_timezone: defaultTimezone && isValidTimeZone(defaultTimezone) ? defaultTimezone : DEFAULT_TIMEZONE,
    categories: await listCategories(db, userId),
    counts: {
      total: milestones.length,
      upcoming: card.upcoming_count,
      past: card.past_count,
      archived: milestones.filter((m) => m.archived).length,
    },
    milestones,
  };
}

const PAGE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>D-Days</title>
<style nonce="__NONCE__">
/*__UI_THEME__*/
  main { max-width: 960px; margin: 0 auto; padding: var(--space-5) var(--space-4) var(--space-6); }
  header.top { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-3); margin-bottom: var(--space-4); }
  h1 { font-size: var(--text-xl); margin: 0; }
  h2 { font-size: var(--text-md); margin: 0 0 var(--space-3); }
  .panel { padding: var(--space-4); margin-bottom: var(--space-4); }
  .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-3); margin-bottom: var(--space-4); }
  .stat { padding: var(--space-3) var(--space-4); }
  .stat .v { font-size: var(--text-xl); font-weight: 800; }
  .stat .k { font-size: var(--text-xs); color: var(--muted); }
  .controls { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
  .controls .sep { width: 1px; align-self: stretch; background: var(--line); margin: 0 var(--space-1); }
  .controls input[type=search], .controls select {
    font: inherit; font-size: var(--text-sm); color: var(--text); background: var(--surface-solid);
    border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 4px var(--space-2);
  }
  .controls input[type=search] { flex: 1 1 180px; min-width: 0; }
  #f-cats { margin-top: var(--space-2); }
  .chart { display: flex; align-items: flex-end; gap: 3px; height: 96px; }
  .bar { flex: 1; background: var(--accent); opacity: 0.85; border-radius: 3px 3px 0 0; min-height: 1px; }
  .bar.past { background: var(--dim); }
  .bar.now { outline: 2px solid var(--text); outline-offset: 1px; }
  .chart-axis { display: flex; justify-content: space-between; font-size: 11px; color: var(--dim); margin-top: var(--space-1); }
  .group-title { font-size: var(--text-xs); font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; margin: var(--space-4) 0 var(--space-2); }
  .group-title:first-child { margin-top: 0; }
  .item { display: flex; gap: var(--space-3); justify-content: space-between; padding: var(--space-3) 0; border-top: 1px solid var(--line); }
  .group-title + .item, .list > .item:first-child { border-top: 0; }
  .item.archived { opacity: 0.65; }
  .item-main { min-width: 0; flex: 1; }
  .item-title { font-weight: 700; word-break: break-word; }
  .item-title .tag { margin-left: var(--space-1); vertical-align: middle; }
  .item-date { color: var(--muted); font-size: var(--text-sm); }
  .item-note { color: var(--muted); font-size: var(--text-sm); white-space: pre-wrap; word-break: break-word; margin-top: var(--space-1); }
  .item-count { text-align: right; flex-shrink: 0; }
  .item-count .d { font-size: var(--text-lg); font-weight: 800; }
  .item-count .s { font-size: var(--text-xs); color: var(--muted); }
  .timeline { position: relative; padding-left: var(--space-5); }
  .timeline::before { content: ""; position: absolute; left: 7px; top: 4px; bottom: 4px; width: 2px; background: var(--line); }
  .timeline .item { position: relative; border-top: 0; }
  .timeline .item::before { content: ""; position: absolute; left: -21px; top: 18px; width: 10px; height: 10px; border-radius: 50%; background: var(--accent); }
  .timeline .item.past::before { background: var(--dim); }
  .timeline .today-mark { font-size: var(--text-xs); font-weight: 700; color: var(--accent); margin: var(--space-1) 0; }
  .empty, .loading, .error { color: var(--muted); text-align: center; padding: var(--space-4) 0; }
  .error { color: var(--warn); }
  @media (max-width: 600px) { .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } .controls .sep { display: none; } }
</style>
</head>
<body>
<main>
  <header class="top"><h1>D-Days</h1><span class="dim num" id="asof"></span></header>
  <section class="stats" id="stats" aria-label="Summary"></section>
  <section class="panel glass" aria-labelledby="trend-h">
    <h2 id="trend-h">Per month, past 12 to next 12</h2>
    <div class="chart" id="chart" role="img"></div>
    <div class="chart-axis"><span id="axis-l"></span><span>Now</span><span id="axis-r"></span></div>
  </section>
  <section class="panel glass" aria-label="Filters">
    <div class="controls" id="controls">
      <span role="group" aria-label="Status" id="f-status"></span>
      <span class="sep"></span>
      <label class="dim">Group <select id="f-group">
        <option value="status">Upcoming / past</option><option value="category">Category</option>
        <option value="month">Month</option><option value="none">None</option></select></label>
      <label class="dim">View <select id="f-view"><option value="list">List</option><option value="timeline">Timeline</option></select></label>
      <button class="chip" id="f-arch" aria-pressed="false">Include archived</button>
      <input type="search" id="f-q" placeholder="Search title or note" aria-label="Search" />
    </div>
    <div class="controls" id="f-cats"></div>
  </section>
  <section class="panel glass" aria-live="polite"><div id="list" class="list"><div class="loading">Loading…</div></div></section>
</main>
<script nonce="__NONCE__">
(function () {
  "use strict";
  var S = { status: "all", group: "status", view: "list", archived: false, cat: null, q: "" };
  var DATA = null;
  var $ = function (id) { return document.getElementById(id); };
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function chip(label, pressed, onclick) {
    var b = h("button", "chip", label);
    b.type = "button";
    b.setAttribute("aria-pressed", pressed ? "true" : "false");
    b.addEventListener("click", onclick);
    return b;
  }
  function isPast(m) { return m.status.phase === "milestone"; }
  function sub(m) {
    if (m.status.phase === "today") return "Today";
    if (m.status.phase === "countdown") return m.status.day_delta === 1 ? "1 day to go" : m.status.day_delta + " days to go";
    return m.status.elapsed ? m.status.elapsed.ymd_text + " ago" : "";
  }

  function visible() {
    var q = S.q.trim().toLowerCase();
    return DATA.milestones.filter(function (m) {
      if (!S.archived && m.archived) return false;
      if (S.status === "upcoming" && isPast(m)) return false;
      if (S.status === "past" && !isPast(m)) return false;
      if (S.cat && m.category !== S.cat) return false;
      if (q && (m.title + " " + (m.note || "")).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function itemEl(m) {
    var row = h("div", "item" + (m.archived ? " archived" : "") + (isPast(m) ? " past" : ""));
    var main = h("div", "item-main");
    var title = h("div", "item-title", m.title);
    if (m.pinned) title.appendChild(h("span", "tag", "Pinned"));
    if (m.category) title.appendChild(h("span", "tag", m.category));
    if (m.archived) title.appendChild(h("span", "tag", "Archived"));
    main.appendChild(title);
    main.appendChild(h("div", "item-date", m.status.date_text + (m.timezone !== DATA.default_timezone ? " (" + m.timezone + ")" : "")));
    if (m.note) main.appendChild(h("div", "item-note", m.note));
    var count = h("div", "item-count num");
    count.appendChild(h("div", "d", m.status.dday_label));
    count.appendChild(h("div", "s", sub(m)));
    row.appendChild(main);
    row.appendChild(count);
    return row;
  }

  function groups(items) {
    if (S.group === "none") return [{ name: null, items: items }];
    var order = [], map = {};
    items.forEach(function (m) {
      var k;
      if (S.group === "category") k = m.category || "Uncategorized";
      else if (S.group === "month") k = MONTHS[Number(m.target_date.slice(5, 7)) - 1] + " " + m.target_date.slice(0, 4);
      else k = isPast(m) ? "Past" : "Upcoming";
      if (!map[k]) { map[k] = []; order.push(k); }
      map[k].push(m);
    });
    return order.map(function (k) { return { name: k, items: map[k] }; });
  }

  function sorted(items) {
    // Upcoming soonest first, past most recent first; timeline is strictly chronological
    return items.slice().sort(function (a, b) {
      if (S.view === "timeline") return a.status.target_epoch_ms - b.status.target_epoch_ms;
      var pa = isPast(a), pb = isPast(b);
      if (pa !== pb) return pa ? 1 : -1;
      return pa ? b.status.target_epoch_ms - a.status.target_epoch_ms : a.status.target_epoch_ms - b.status.target_epoch_ms;
    });
  }

  function renderList() {
    var list = $("list");
    list.textContent = "";
    list.className = S.view === "timeline" ? "list timeline" : "list";
    var items = sorted(visible());
    if (!items.length) { list.appendChild(h("div", "empty", DATA.milestones.length ? "No items match these filters." : "No D-Days yet.")); return; }
    if (S.view === "timeline") {
      var marked = false;
      items.forEach(function (m) {
        if (!marked && !isPast(m)) { list.appendChild(h("div", "today-mark", "Today")); marked = true; }
        list.appendChild(itemEl(m));
      });
      if (!marked) list.appendChild(h("div", "today-mark", "Today"));
      return;
    }
    groups(items).forEach(function (g) {
      if (g.name) list.appendChild(h("div", "group-title", g.name + " (" + g.items.length + ")"));
      g.items.forEach(function (m) { list.appendChild(itemEl(m)); });
    });
  }

  function renderControls() {
    var st = $("f-status");
    st.textContent = "";
    [["all", "All"], ["upcoming", "Upcoming"], ["past", "Past"]].forEach(function (o) {
      st.appendChild(chip(o[1], S.status === o[0], function () { S.status = o[0]; renderControls(); renderList(); }));
      st.appendChild(document.createTextNode(" "));
    });
    $("f-arch").setAttribute("aria-pressed", S.archived ? "true" : "false");
    var cats = $("f-cats");
    cats.textContent = "";
    var all = DATA.categories.slice();
    DATA.milestones.forEach(function (m) { if (m.category && all.indexOf(m.category) < 0) all.push(m.category); });
    if (!all.length) { cats.style.display = "none"; return; }
    cats.appendChild(chip("All categories", !S.cat, function () { S.cat = null; renderControls(); renderList(); }));
    all.forEach(function (c) {
      cats.appendChild(chip(c, S.cat === c, function () { S.cat = S.cat === c ? null : c; renderControls(); renderList(); }));
    });
  }

  function renderStats() {
    var el = $("stats");
    el.textContent = "";
    [["Total", DATA.counts.total], ["Upcoming", DATA.counts.upcoming], ["Past", DATA.counts.past], ["Archived", DATA.counts.archived]].forEach(function (s) {
      var box = h("div", "stat glass");
      box.appendChild(h("div", "v num", s[1]));
      box.appendChild(h("div", "k", s[0]));
      el.appendChild(box);
    });
    $("asof").textContent = "As of " + new Date(DATA.now_ms).toLocaleString();
  }

  function renderChart() {
    var now = new Date(DATA.now_ms);
    var base = now.getUTCFullYear() * 12 + now.getUTCMonth();
    var buckets = [];
    for (var i = -12; i <= 12; i++) buckets.push(0);
    DATA.milestones.forEach(function (m) {
      if (m.archived) return;
      var idx = Number(m.target_date.slice(0, 4)) * 12 + Number(m.target_date.slice(5, 7)) - 1 - base;
      if (idx >= -12 && idx <= 12) buckets[idx + 12]++;
    });
    var max = Math.max.apply(null, buckets.concat([1]));
    var chart = $("chart");
    chart.textContent = "";
    var desc = [];
    buckets.forEach(function (n, i) {
      var idx = base + i - 12, label = MONTHS[idx % 12] + " " + Math.floor(idx / 12);
      var bar = h("div", "bar" + (i < 12 ? " past" : "") + (i === 12 ? " now" : ""));
      bar.style.height = (n / max) * 100 + "%";
      bar.title = label + ": " + n;
      chart.appendChild(bar);
      if (n) desc.push(label + " " + n);
    });
    chart.setAttribute("aria-label", desc.length ? "Items per month: " + desc.join(", ") : "No items in this range");
    var l = base - 12, r = base + 12;
    $("axis-l").textContent = MONTHS[l % 12] + " " + Math.floor(l / 12);
    $("axis-r").textContent = MONTHS[r % 12] + " " + Math.floor(r / 12);
  }

  $("f-group").addEventListener("change", function (e) { S.group = e.target.value; renderList(); });
  $("f-view").addEventListener("change", function (e) { S.view = e.target.value; renderList(); });
  $("f-arch").addEventListener("click", function () { S.archived = !S.archived; renderControls(); renderList(); });
  $("f-q").addEventListener("input", function (e) { S.q = e.target.value; renderList(); });

  fetch("/dashboard/api/milestones", { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (d) { DATA = d; renderStats(); renderChart(); renderControls(); renderList(); })
    .catch(function (err) {
      var list = $("list");
      list.textContent = "";
      list.appendChild(h("div", "error", "Could not load data (" + err.message + "). Reload to try again."));
    });
})();
</script>
</body>
</html>
`;

export function dashboardHtml(nonce: string): string {
  return PAGE.replace("/*__UI_THEME__*/", UI_THEME_CSS).replaceAll("__NONCE__", nonce);
}

export function dashboardCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}
