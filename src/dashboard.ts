/**
 * GET /dashboard: full, read-only web view of the user's D-Days.
 * Warm, opaque, flat design with a connected detail drawer. A small static page (inline CSS/JS, CSP-nonced) that fetches GET /dashboard/api/milestones.
 * Both routes sit behind Cloudflare Access and are re-verified in the Worker (src/access.ts).
 *
 * The page script is inside String.raw: no backticks or dollar-brace sequences in it.
 */
import { listCategories, listMilestones } from "./db.ts";
import { toCardSummary, toMilestoneView, type MilestoneView } from "./server.ts";
import { DEFAULT_TIMEZONE, isValidTimeZone } from "./time.ts";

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
<script nonce="__NONCE__">try { if (localStorage.getItem("dd-theme") === "dark") document.documentElement.setAttribute("data-theme", "dark"); } catch (e) {}</script>
<style nonce="__NONCE__">
  :root {
    color-scheme: light;
    --font: "Inter", "Inter var", ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    --bg: #f7f5f1;          /* warm off-white page */
    --surface: #fbfaf7;     /* opaque card surface */
    --raised: #ffffff;      /* drawer + selected strip */
    --line: #e7e3dc;        /* thin borders */
    --hair: #efece6;        /* row hairlines */
    --text: #111111;
    --muted: #6b6b6b;       /* 5.3:1 on --bg */
    --dim: #8a8a8a;
    --btn: #111111; --btn-text: #ffffff;
    --pill-up-bg: #e8f0ff; --pill-up: #1e40af;
    --pill-today-bg: #fff3d6; --pill-today: #8a4b00;
    --pill-past-bg: #eeece8; --pill-past: #4a4a4a;
    --pill-arch-bg: #f1ece4; --pill-arch: #6b5a3e;
    --shadow-drawer: 0 2px 6px rgba(20, 16, 8, 0.04), 0 24px 64px rgba(20, 16, 8, 0.12);
    --r-drawer: 28px; --r-row: 16px;
    --drawer-w: min(440px, calc(100vw - 48px));
    --inset: 16px;
  }
  :root[data-theme="dark"] {
      color-scheme: dark;
      --bg: #141312; --surface: #1b1a18; --raised: #22211f;
      --line: #2f2d2a; --hair: #262422;
      --text: #f4f2ee; --muted: #a8a49c; --dim: #8a867f;
      --btn: #f4f2ee; --btn-text: #111111;
      --pill-up-bg: #1d2a44; --pill-up: #a9c4ff;
      --pill-today-bg: #3a2c10; --pill-today: #ffd27a;
      --pill-past-bg: #2a2826; --pill-past: #c9c5bd;
      --pill-arch-bg: #2e281f; --pill-arch: #d4c19f;
      --shadow-drawer: 0 2px 6px rgba(0, 0, 0, 0.3), 0 24px 64px rgba(0, 0, 0, 0.5);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { background: var(--bg); color: var(--text); font: 14px/1.5 var(--font); -webkit-font-smoothing: antialiased; font-feature-settings: "cv11", "ss01"; }
  .num { font-variant-numeric: tabular-nums; }
  button { font: inherit; color: inherit; }
  :focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }

  main { max-width: 960px; margin: 0 auto; padding: 32px 20px 48px; }
  .theme { border: 1px solid var(--line); background: var(--raised); color: var(--text); border-radius: 999px; padding: 6px 12px; font-size: 13px; cursor: pointer; min-height: 36px; }
  header.top { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 20px; }
  h1 { font-size: 26px; font-weight: 750; letter-spacing: -0.02em; margin: 0; }



  .group-title { font-size: 12px; font-weight: 650; color: var(--muted); margin: 14px 12px 4px; }
  .group-title:first-child { margin-top: 8px; }
  .item {
    display: flex; width: 100%; gap: 12px; justify-content: space-between; align-items: center; text-align: left;
    padding: 12px; border: 0; background: transparent; cursor: pointer; position: relative;
    border-radius: var(--r-row); transition: filter .25s ease, opacity .25s ease, background-color .2s ease;
  }
  .item::before { content: ""; position: absolute; left: 12px; right: 12px; top: 0; height: 1px; background: var(--hair); }
  .group-title + .item::before, .list > .item:first-child::before, .item.sel::before, .item.sel + .item::before { display: none; }
  .item:hover { background: color-mix(in srgb, var(--raised) 70%, transparent); }
  .item.archived .item-title { color: var(--muted); }
  .item-main { min-width: 0; flex: 1; display: block; }
  .item-title { display: block; font-weight: 650; word-break: break-word; }
  .item-date { display: block; color: var(--muted); font-size: 13px; }
  .item-right { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
  .item-count { display: block; text-align: right; min-width: 64px; }
  .item-count .d { display: block; font-size: 16px; font-weight: 700; white-space: nowrap; }
  .item-count .s { display: block; font-size: 12px; color: var(--muted); }
  .pill { display: inline-block; font-size: 11px; font-weight: 600; line-height: 1; padding: 4px 8px; border-radius: 999px; white-space: nowrap; }
  .pill.up { background: var(--pill-up-bg); color: var(--pill-up); }
  .pill.today { background: var(--pill-today-bg); color: var(--pill-today); }
  .pill.past { background: var(--pill-past-bg); color: var(--pill-past); }
  .pill.arch { background: var(--pill-arch-bg); color: var(--pill-arch); }
  .tag { font-size: 11px; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 1px 7px; margin-left: 6px; vertical-align: 1px; font-weight: 500; }

  .empty, .loading, .error { color: var(--muted); text-align: center; padding: 20px 0; }
  .error { color: #b42318; }

  /* ---- Hero, progress, category colour, grid ---- */
  .prog { display: block; height: 3px; border-radius: 3px; background: var(--hair); overflow: hidden; margin-top: 6px; max-width: 240px; }
  .prog > i { display: block; height: 100%; background: var(--cat, var(--text)); border-radius: inherit; }
  .prog-t { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--cat, var(--dim)); margin-right: 8px; vertical-align: 1px; flex-shrink: 0; }
  .pill.rep { background: transparent; color: var(--muted); border: 1px solid var(--line); }
  .live { font-variant-numeric: tabular-nums; }
  .list.grid { display: grid; padding: 0; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; padding: 8px; }
  .list.grid .group-title, .list.grid .empty, .list.grid .loading, .list.grid .error { grid-column: 1 / -1; margin-left: 4px; }
  .list.grid .item { flex-direction: column; align-items: stretch; justify-content: space-between; min-height: 150px; padding: 16px; border: 1px solid var(--line); background: color-mix(in srgb, var(--cat, var(--dim)) 9%, var(--raised)); }
  .list.grid .item::before { display: none; }
  .list.grid .item-right { justify-content: space-between; align-items: flex-end; margin-top: 12px; }
  .list.grid .item-count .d { font-size: 28px; font-weight: 800; letter-spacing: -0.02em; }
  body.open .list.grid .item.sel { border-radius: var(--r-row); box-shadow: none; outline: 2px solid var(--text); }

  /* ---- Detail drawer + progressive blur ---- */
  body.open { overflow: hidden; }
  body.open .item { --d: 6; filter: blur(calc(var(--d) * 0.55px)); opacity: calc(1 - var(--d) * 0.11); }
  body.open .group-title, body.open .today-mark { filter: blur(1.5px); opacity: 0.5; }
  body.open .fade-all { filter: blur(3.5px); opacity: 0.32; transition: filter .25s ease, opacity .25s ease; }
  body.open .item.sel { filter: none; opacity: 1; background: var(--raised); border-radius: var(--r-row) 0 0 var(--r-row); z-index: 31; box-shadow: inset 1px 1px 0 var(--line), inset 0 -1px 0 var(--line); }
  .scrim { position: fixed; inset: 0; z-index: 30; background: transparent; }
  .scrim[hidden], .drawer[hidden], .bridge[hidden] { display: none; }
  .drawer {
    position: fixed; z-index: 33; top: var(--inset); right: var(--inset); bottom: var(--inset); width: var(--drawer-w);
    background: var(--raised); border: 1px solid var(--line); border-radius: var(--r-drawer); box-shadow: var(--shadow-drawer);
    display: flex; flex-direction: column; overflow: hidden; animation: drawer-in .28s cubic-bezier(.2, .8, .2, 1);
  }
  @keyframes drawer-in { from { transform: translateX(24px); opacity: 0; } to { transform: none; opacity: 1; } }
  /* Strip joining the selected row to the drawer's left edge; concave joints via pseudo-elements */
  .bridge { position: fixed; z-index: 34; background: var(--raised); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); pointer-events: none; --j: 14px; }
  .bridge::before, .bridge::after { content: ""; position: absolute; right: 0; width: var(--j); height: var(--j); }
  .bridge::before { bottom: 100%; margin-bottom: 1px; background: radial-gradient(circle at 0 0, transparent calc(var(--j) - 1px), var(--line) calc(var(--j) - 1px), var(--line) var(--j), var(--raised) calc(var(--j) + 0.5px)); }
  .bridge::after { top: 100%; margin-top: 1px; background: radial-gradient(circle at 0 100%, transparent calc(var(--j) - 1px), var(--line) calc(var(--j) - 1px), var(--line) var(--j), var(--raised) calc(var(--j) + 0.5px)); }
  .d-head { padding: 22px 24px 8px; display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .d-head h2 { font-size: 20px; font-weight: 750; letter-spacing: -0.01em; margin: 6px 0 0; word-break: break-word; }
  .x { border: 1px solid var(--line); background: transparent; border-radius: 999px; width: 32px; height: 32px; cursor: pointer; flex-shrink: 0; font-size: 16px; line-height: 1; }
  .d-body { padding: 8px 24px 16px; overflow-y: auto; flex: 1; }
  .d-big { font-size: 40px; font-weight: 750; letter-spacing: -0.02em; line-height: 1.1; }
  .d-sub { color: var(--muted); margin-bottom: 16px; }
  dl.fields { margin: 0; display: grid; grid-template-columns: auto 1fr; }
  dl.fields dt, dl.fields dd { padding: 10px 0; border-top: 1px solid var(--hair); margin: 0; font-size: 13px; }
  dl.fields dt { color: var(--muted); padding-right: 16px; }
  dl.fields dd { text-align: right; font-weight: 550; word-break: break-word; }
  .d-note-h { font-size: 12px; font-weight: 650; color: var(--muted); margin: 20px 0 6px; }
  .d-note { white-space: pre-wrap; word-break: break-word; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; }
  .d-foot { padding: 16px 24px 22px; }
  .primary { display: block; width: 100%; border: 0; border-radius: 14px; padding: 13px 16px; background: var(--btn); color: var(--btn-text); font-weight: 650; cursor: pointer; }

  @media (prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce) {
    body.open .item, body.open .fade-all { filter: none !important; opacity: 0.35; transition: none; }
    body.open .item.sel { opacity: 1; }
    .drawer { animation: none; }
  }
  @media (max-width: 720px) {
    .bridge { display: none !important; }
    body.open .item, body.open .fade-all, body.open .item.sel { filter: none; opacity: 0.35; background: transparent; }
    .scrim { background: rgba(0, 0, 0, 0.25); }
    .drawer { top: 0; left: 0; right: 0; bottom: 0; width: auto; border-radius: 0; border: 0; animation-name: sheet-in; }
    @keyframes sheet-in { from { transform: translateY(32px); opacity: 0; } to { transform: none; opacity: 1; } }
  }
</style>
</head>
<body>
<main id="page">
  <header class="top fade-all"><h1>D-Days</h1><button class="theme" id="theme" type="button" aria-pressed="false">Dark mode</button></header>
  <section aria-live="polite"><div id="list" class="list"><div class="loading">Loading…</div></div></section>
</main>
<div class="scrim" id="scrim" hidden></div>
<div class="bridge" id="bridge" hidden aria-hidden="true"></div>
<aside class="drawer" id="drawer" role="dialog" aria-modal="true" aria-labelledby="d-title" hidden>
  <div class="d-head"><div><span id="d-pill"></span><h2 id="d-title"></h2></div><button class="x" id="d-x" type="button" aria-label="Close details">✕</button></div>
  <div class="d-body" id="d-body"></div>
  <div class="d-foot"><button class="primary" id="d-done" type="button">Done</button></div>
</aside>
<script nonce="__NONCE__">
(function () {
  "use strict";
  // Light by default; the header button toggles dark and remembers it
  function syncTheme() {
    var dark = document.documentElement.getAttribute("data-theme") === "dark";
    var b = $("theme");
    b.textContent = dark ? "Light mode" : "Dark mode";
    b.setAttribute("aria-pressed", dark ? "true" : "false");
  }
  // Card grid, counts in days; archived items are hidden
  var S = { view: "grid", unit: "days" };
  var T0 = performance.now();
  function nowMs() { return DATA.now_ms + (performance.now() - T0); }
  var PALETTE = ["#2563eb", "#db2777", "#16a34a", "#ea580c", "#7c3aed", "#0891b2", "#ca8a04", "#dc2626"];
  function catColor(c) {
    if (!c) return "";
    var all = DATA.categories, i = all.indexOf(c);
    if (i < 0) { i = 0; for (var k = 0; k < c.length; k++) i = (i * 31 + c.charCodeAt(k)) >>> 0; }
    return PALETTE[i % PALETTE.length];
  }
  function paint(el, m) { var c = catColor(m.category); if (c) el.style.setProperty("--cat", c); }
  function pad(n) { return n < 10 ? "0" + n : String(n); }
  // Live clock: "3d 04:05:06" until the target instant
  function clockText(ms) {
    if (ms <= 0) return "Now";
    var t = Math.floor(ms / 1000), d = Math.floor(t / 86400), hh = Math.floor((t % 86400) / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
    return (d ? d + "d " : "") + pad(hh) + ":" + pad(mm) + ":" + pad(ss);
  }
  function isLive(m, horizonMs) {
    var left = m.status.target_epoch_ms - nowMs();
    return m.status.phase !== "milestone" && left > 0 && left <= horizonMs;
  }
  function stamp(s) { var t = Date.parse(String(s).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z")); return isNaN(t) ? null : t; }
  // Share of the current cycle elapsed: created (or previous yearly occurrence) -> target
  function progress(m) {
    if (m.status.phase !== "countdown") return null;
    var start = m.status.cycle_start_epoch_ms || stamp(m.created_at), end = m.status.target_epoch_ms;
    if (!start || !(end > start)) return null;
    return Math.max(0, Math.min(1, (nowMs() - start) / (end - start)));
  }
  function progEl(m) {
    var p = progress(m);
    if (p === null) return null;
    var bar = h("span", "prog");
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", String(Math.round(p * 100)));
    bar.setAttribute("aria-label", Math.round(p * 100) + "% of the wait elapsed");
    var fill = h("i"); fill.style.width = (p * 100).toFixed(1) + "%";
    bar.appendChild(fill);
    return bar;
  }
  function dim(y, mo) { return new Date(Date.UTC(y, mo, 0)).getUTCDate(); }
  // Calendar difference between two YYYY-MM-DD strings (a <= b)
  function diffYMD(a, b) {
    var A = a.split("-").map(Number), B = b.split("-").map(Number);
    var months = (B[0] - A[0]) * 12 + (B[1] - A[1]);
    function add(n) { var t = A[0] * 12 + (A[1] - 1) + n, y = Math.floor(t / 12), mo = (t % 12) + 1; return Date.UTC(y, mo - 1, Math.min(A[2], dim(y, mo))); }
    var bms = Date.UTC(B[0], B[1] - 1, B[2]);
    if (add(months) > bms) months--;
    return { y: Math.floor(months / 12), m: months % 12, d: Math.round((bms - add(months)) / 864e5), months: months };
  }
  function countText(m) {
    var dd = m.status.day_delta, n = Math.abs(dd);
    if (dd === 0 || S.unit === "days") return m.status.dday_label;
    if (S.unit === "weeks") return Math.floor(n / 7) + "w" + (n % 7 ? " " + (n % 7) + "d" : "");
    var x = dd > 0 ? diffYMD(m.status.today, m.status.occurrence_date) : diffYMD(m.status.occurrence_date, m.status.today);
    if (S.unit === "months") return x.months + "mo" + (x.d ? " " + x.d + "d" : "");
    return (x.y ? x.y + "y " : "") + (x.m ? x.m + "m " : "") + x.d + "d";
  }
  function ann(m) { return m.status.anniversary ? ordinal(m.status.anniversary) + " anniversary" : ""; }
  function ordinal(n) { var r = n % 100; if (r >= 11 && r <= 13) return n + "th"; return n + (["th", "st", "nd", "rd"][n % 10] || "th"); }
  var DATA = null, SEL = null, lastFocus = null;
  var $ = function (id) { return document.getElementById(id); };
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function isPast(m) { return m.status.phase === "milestone"; }
  function sub(m) {
    if (isLive(m, 48 * 3600e3)) return clockText(m.status.target_epoch_ms - nowMs());
    if (m.status.phase === "today") return ann(m) ? "Today · " + ann(m) : "Today";
    if (m.status.phase === "countdown") return (m.status.day_delta === 1 ? "1 day to go" : m.status.day_delta + " days to go") + (ann(m) ? " · " + ann(m) : "");
    return m.status.elapsed ? m.status.elapsed.ymd_text + " ago" : "";
  }
  function pill(m) {
    if (m.archived) return h("span", "pill arch", "Archived");
    if (m.repeat === "yearly" && m.status.phase === "countdown") return h("span", "pill rep", "Yearly");
    if (m.status.phase === "today") return h("span", "pill today", "Today");
    return m.status.phase === "countdown" ? h("span", "pill up", "Upcoming") : h("span", "pill past", "Past");
  }

  function itemEl(m) {
    var row = h("button", "item" + (m.archived ? " archived" : "") + (isPast(m) ? " past" : ""));
    row.type = "button";
    row.setAttribute("data-id", String(m.id));
    row.setAttribute("aria-haspopup", "dialog");
    paint(row, m);
    var main = h("span", "item-main");
    var title = h("span", "item-title");
    title.appendChild(h("span", "dot"));
    title.appendChild(document.createTextNode(m.title));
    if (m.pinned) title.appendChild(h("span", "tag", "Pinned"));
    if (m.category) title.appendChild(h("span", "tag", m.category));
    main.appendChild(title);
    main.appendChild(h("span", "item-date", m.status.date_text + (m.timezone !== DATA.default_timezone ? " (" + m.timezone + ")" : "")));
    var bar = progEl(m);
    if (bar) main.appendChild(bar);
    var right = h("span", "item-right");
    right.appendChild(pill(m));
    var count = h("span", "item-count num");
    count.appendChild(h("span", "d", countText(m)));
    var s2 = h("span", "s live", sub(m));
    s2.setAttribute("data-live", String(m.id));
    count.appendChild(s2);
    right.appendChild(count);
    row.appendChild(main);
    row.appendChild(right);
    row.addEventListener("click", function () { openDrawer(m, row); });
    return row;
  }

  // Pinned first, then upcoming soonest first, then past most recent first
  function sorted(items) {
    return items.slice().sort(function (a, b) {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      var pa = isPast(a), pb = isPast(b);
      if (pa !== pb) return pa ? 1 : -1;
      return pa ? b.status.target_epoch_ms - a.status.target_epoch_ms : a.status.target_epoch_ms - b.status.target_epoch_ms;
    });
  }

  function renderList() {
    var list = $("list");
    list.textContent = "";
    list.className = "list grid";
    var items = sorted(DATA.milestones.filter(function (m) { return !m.archived; }));
    if (!items.length) { list.appendChild(h("div", "empty", "No D-Days yet.")); return; }
    var pastShown = false;
    items.forEach(function (m) {
      if (!m.pinned && isPast(m) && !pastShown) { list.appendChild(h("div", "group-title", "Past")); pastShown = true; }
      list.appendChild(itemEl(m));
    });
  }

  // ---- Drawer ----
  function field(dl, k, v) {
    if (v === null || v === undefined || v === "") return;
    dl.appendChild(h("dt", null, k));
    dl.appendChild(h("dd", "num", v));
  }
  function fmtStamp(s) {
    var d = new Date(String(s).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z"));
    return isNaN(d.getTime()) ? s : d.toLocaleString();
  }
  function renderDrawer(m) {
    $("d-title").textContent = m.title;
    var p = $("d-pill"); p.textContent = ""; p.appendChild(pill(m));
    var body = $("d-body");
    body.textContent = "";
    var big = h("div", "d-big num", countText(m));
    body.appendChild(big);
    var ds = h("div", "d-sub live", sub(m));
    ds.setAttribute("data-live", String(m.id));
    body.appendChild(ds);
    var bar = progEl(m);
    if (bar) {
      paint(body, m);
      body.appendChild(bar);
      body.appendChild(h("div", "prog-t", Math.round(progress(m) * 100) + "% of the wait elapsed"));
      bar.style.marginBottom = "4px";
    }
    if (bar) body.lastChild.style.marginBottom = "16px";
    var dl = h("dl", "fields");
    field(dl, "Date", m.status.date_text);
    field(dl, "Time", m.target_time);
    field(dl, "Time zone", m.timezone);
    field(dl, "Day difference", (m.status.day_delta > 0 ? "+" : "") + m.status.day_delta + " days");
    if (m.status.remaining && m.status.phase !== "milestone") field(dl, "Remaining", (m.status.remaining.days ? m.status.remaining.days + "d " : "") + m.status.remaining.hms_text);
    if (m.status.elapsed) field(dl, "Elapsed", m.status.elapsed.ymd_text);
    field(dl, "Repeats", m.repeat === "yearly" ? "Every year" : "No");
    if (m.repeat === "yearly") {
      field(dl, "Original date", m.target_date);
      if (m.status.anniversary) field(dl, "Next", ordinal(m.status.anniversary) + " anniversary");
      if (m.status.since) field(dl, "Since original", m.status.since.ymd_text);
    }
    field(dl, "In weeks", Math.floor(Math.abs(m.status.day_delta) / 7) + "w " + (Math.abs(m.status.day_delta) % 7) + "d");
    if (m.status.day_delta) {
      var x = m.status.day_delta > 0 ? diffYMD(m.status.today, m.status.occurrence_date) : diffYMD(m.status.occurrence_date, m.status.today);
      field(dl, "In months", x.months + " months " + x.d + " days");
    }
    field(dl, "Category", m.category || "None");
    field(dl, "Pinned", m.pinned ? "Yes" : "No");
    field(dl, "Archived", m.archived ? "Yes" : "No");
    field(dl, "Created", fmtStamp(m.created_at));
    field(dl, "Updated", fmtStamp(m.updated_at));
    field(dl, "ID", m.id);
    body.appendChild(dl);
    body.appendChild(h("div", "d-note-h", "Notes"));
    body.appendChild(h("div", "d-note", m.note || "No notes."));
  }
  function rows() { return Array.prototype.slice.call(document.querySelectorAll("#list .item")); }
  function applyDistances() {
    var all = rows(), idx = all.indexOf(SEL);
    all.forEach(function (r, i) {
      r.classList.toggle("sel", r === SEL);
      if (r === SEL) r.style.removeProperty("--d");
      else r.style.setProperty("--d", String(Math.min(Math.abs(i - idx), 6)));
    });
  }
  var raf = 0;
  function placeBridge() {
    raf = 0;
    var br = $("bridge");
    if (!SEL || S.view === "grid" || !SEL.classList.contains("item") || window.matchMedia("(max-width: 720px)").matches) { br.hidden = true; return; }
    // offset* ignores the entry transform, so the strip lands on the drawer's resting edge
    var dr = $("drawer"), r = SEL.getBoundingClientRect();
    var d = { left: dr.offsetLeft, top: dr.offsetTop, bottom: dr.offsetTop + dr.offsetHeight };
    var top = r.top, bottom = r.bottom;
    // Only connect while the row sits beside the drawer's straight edge
    if (top < d.top + 30 || bottom > d.bottom - 30) { br.hidden = true; SEL.style.borderRadius = ""; return; }
    br.hidden = false;
    // Strip runs from the row's right end (or the drawer edge if the row passes under it) into the drawer border
    // and reaches back far enough to cover the drawer's soft shadow falling on the row
    var left = Math.max(r.left + 1, Math.min(r.right, d.left) - 72);
    br.style.left = left + "px";
    br.style.top = top + "px";
    br.style.height = r.height + "px";
    br.style.width = d.left + 2 - left + "px";
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(placeBridge); }
  function openDrawer(m, row) {
    lastFocus = row;
    SEL = row;
    renderDrawer(m);
    document.body.classList.add("open");
    $("scrim").hidden = false;
    $("drawer").hidden = false;
    $("page").setAttribute("aria-hidden", "true");
    applyDistances();
    var dr = $("drawer"), r = row.getBoundingClientRect();
    if (r.top < dr.offsetTop + 40 || r.bottom > dr.offsetTop + dr.offsetHeight - 40) row.scrollIntoView({ block: "center" });
    placeBridge();
    $("d-x").focus();
  }
  function closeDrawer() {
    if (!SEL) return;
    document.body.classList.remove("open");
    $("scrim").hidden = true;
    $("drawer").hidden = true;
    $("bridge").hidden = true;
    $("page").removeAttribute("aria-hidden");
    rows().forEach(function (r) { r.classList.remove("sel"); r.style.removeProperty("--d"); });
    SEL = null;
    if (lastFocus && document.body.contains(lastFocus)) lastFocus.focus();
  }
  $("scrim").addEventListener("click", closeDrawer);
  $("d-x").addEventListener("click", closeDrawer);
  $("d-done").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", function (e) {
    if (!SEL) return;
    if (e.key === "Escape") { e.preventDefault(); closeDrawer(); return; }
    if (e.key === "Tab") {
      var f = $("drawer").querySelectorAll("button, [tabindex]:not([tabindex='-1'])");
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!$("drawer").contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    }
  });
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", schedule, { passive: true });


  var BYID = {};
  // Tick live countdowns once a second
  function tick() {
    if (!DATA) return;
    var nodes = document.querySelectorAll("[data-live]");
    for (var i = 0; i < nodes.length; i++) {
      var id = nodes[i].getAttribute("data-live");
      var m = BYID[id];
      if (m && isLive(m, 48 * 3600e3)) nodes[i].textContent = clockText(m.status.target_epoch_ms - nowMs());
    }
  }
  setInterval(tick, 1000);
  syncTheme();
  $("theme").addEventListener("click", function () {
    var dark = document.documentElement.getAttribute("data-theme") !== "dark";
    if (dark) document.documentElement.setAttribute("data-theme", "dark"); else document.documentElement.removeAttribute("data-theme");
    try { localStorage.setItem("dd-theme", dark ? "dark" : "light"); } catch (e) {}
    syncTheme();
  });

  fetch("/dashboard/api/milestones", { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (d) { DATA = d; T0 = performance.now(); d.milestones.forEach(function (m) { BYID[m.id] = m; }); renderList(); })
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
  return PAGE.replaceAll("__NONCE__", nonce);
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
