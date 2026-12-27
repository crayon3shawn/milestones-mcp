/**
 * ui://milestones/app.html: the MCP Apps interactive card (fully self-contained, no external CDN).
 * Talks to the host over postMessage JSON-RPC:
 *   ui/initialize -> ui/notifications/initialized, receives ui/notifications/tool-result,
 *   calls tools via tools/call, reports height via ui/notifications/size-changed.
 *
 * Note: the whole HTML is wrapped in String.raw, so the inline script must not use
 * backticks or a dollar sign followed by an opening brace.
 *
 * UI text is English by default; zh-TW is picked from the host's hostContext.locale,
 * then navigator.language.
 */
import pkg from "../package.json" with { type: "json" };

const TEMPLATE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>D-Day Countdowns &amp; Milestones</title>
<style>
  :root {
    --bg: #0f1115;
    --card: #181b22;
    --card-2: #1f232c;
    --line: #2a2f3a;
    --text: #f3f4f6;
    --muted: #9aa0ab;
    --dim: #6b7280;
    --yellow: #f5c518;
    --yellow-soft: rgba(245, 197, 24, 0.14);
    --teal: #5eead4;
    --teal-soft: rgba(94, 234, 212, 0.12);
    --red: #f87171;
    --red-line: rgba(248, 113, 113, 0.45);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 14px; line-height: 1.5; -webkit-font-smoothing: antialiased;
  }
  #app { max-width: 720px; margin: 0 auto; padding: 20px 16px 24px; }
  button { font: inherit; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
  .num { font-variant-numeric: tabular-nums; }

  /* Hero (pinned item) */
  .hero { text-align: center; padding: 12px 8px 24px; }
  .hero-tag { color: var(--muted); font-size: 12px; letter-spacing: 0.04em; }
  .hero-title { font-size: 22px; font-weight: 800; margin: 6px 0 2px; word-break: break-word; }
  .hero-label { display: inline-block; margin-top: 6px; font-size: 12px; font-weight: 700; padding: 2px 10px; border-radius: 999px; }
  .hero-label.up { color: var(--teal); background: var(--teal-soft); }
  .hero-label.down { color: var(--yellow); background: var(--yellow-soft); }
  .hero-label.today { color: #14161b; background: var(--yellow); }
  .hero-days { display: flex; align-items: baseline; justify-content: center; gap: 6px; margin-top: 2px; }
  .hero-days .big { font-size: 84px; font-weight: 900; line-height: 1.05; color: var(--yellow); letter-spacing: -0.02em; }
  .hero-days .big.up { color: var(--teal); }
  .hero-sub { font-size: 20px; font-weight: 700; color: var(--text); margin-top: 2px; }
  .hero-date { color: var(--muted); margin-top: 10px; }
  .hero-note { color: var(--muted); margin-top: 2px; white-space: pre-wrap; word-break: break-word; }
  /* Compact mode (pinned_only) */
  #app.compact { padding: 12px 12px 14px; }
  .compact .hero { padding: 4px 4px 10px; }
  .compact .hero-title { font-size: 18px; }
  .compact .hero-days .big { font-size: 60px; }
  .compact .hero-sub { font-size: 16px; }
  .compact .hero-date { margin-top: 6px; font-size: 13px; }
  .compact-actions { display: flex; justify-content: center; gap: 8px; margin-top: 4px; }
  .compact-empty { text-align: center; color: var(--muted); padding: 16px 8px; border: 1px dashed var(--line); border-radius: 14px; }
  .compact-empty .compact-actions { margin-top: 10px; }
  .link-btn { background: none; border: 0; color: var(--muted); font-size: 12px; padding: 2px 6px; text-decoration: underline; }
  .link-btn:hover { color: var(--text); }
  .hero-empty { text-align: center; color: var(--muted); padding: 28px 8px; border: 1px dashed var(--line); border-radius: 16px; margin-bottom: 20px; }

  /* Section header */
  .section-head { display: flex; align-items: center; justify-content: space-between; margin: 8px 0 12px; gap: 12px; }
  .section-head h2 { font-size: 18px; font-weight: 800; margin: 0; }
  .btn-primary { background: var(--yellow); color: #14161b; border: 0; border-radius: 999px; padding: 8px 16px; font-weight: 800; white-space: nowrap; }
  .btn-primary:hover { filter: brightness(1.05); }

  .filters { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .chip { background: transparent; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 3px 12px; font-size: 12px; }
  .chip.on { color: #14161b; background: var(--text); border-color: var(--text); }

  /* Cards */
  .card { background: var(--card); border-radius: 16px; padding: 16px; margin-bottom: 12px; border: 1px solid transparent; }
  .card.pinned { border-color: rgba(245, 197, 24, 0.35); }
  .card.up { box-shadow: inset 3px 0 0 var(--teal); }
  .card.archived { opacity: 0.6; }
  .card-main { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; }
  .card-info { min-width: 0; flex: 1; }
  .card-title { font-size: 16px; font-weight: 800; word-break: break-word; }
  .tags { display: inline-flex; flex-wrap: wrap; gap: 4px; vertical-align: middle; margin-left: 4px; }
  .tag { font-size: 11px; font-weight: 700; border-radius: 6px; padding: 1px 6px; white-space: nowrap; }
  .tag.pin { color: var(--yellow); background: var(--yellow-soft); }
  .tag.cat { color: var(--muted); background: var(--card-2); }
  .tag.up { color: var(--teal); background: var(--teal-soft); }
  .tag.arch { color: var(--dim); background: var(--card-2); }
  .card-date { color: var(--muted); font-size: 13px; margin-top: 4px; }
  .card-note { color: var(--muted); font-size: 13px; margin-top: 2px; white-space: pre-wrap; word-break: break-word; }
  .card-count { text-align: right; flex-shrink: 0; }
  .card-count .pre { font-size: 12px; font-weight: 700; color: var(--teal); }
  .card-count .pre.down { color: var(--muted); }
  .card-count .pre.today { color: var(--yellow); }
  .card-count .days { font-size: 28px; font-weight: 900; color: var(--yellow); line-height: 1.1; }
  .card-count .days.up { color: var(--teal); }
  .card-count .sub { color: var(--text); font-size: 13px; font-weight: 600; }

  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .btn { background: transparent; color: var(--text); border: 1px solid #3a3f4b; border-radius: 999px; padding: 5px 14px; font-size: 13px; font-weight: 600; }
  .btn:hover { background: var(--card-2); }
  .btn.pin-on { background: var(--yellow); border-color: var(--yellow); color: #14161b; font-weight: 800; }
  .btn.danger { color: var(--red); border-color: var(--red-line); }
  .btn.danger.confirm { background: rgba(248, 113, 113, 0.14); }

  .x { background: none; border: 0; color: var(--dim); font-size: 16px; padding: 0 4px; }
  .x:hover { color: var(--red); }
  .btn, .chip, .btn-primary { white-space: nowrap; }

  /* Form */
  .form { background: var(--card); border-radius: 16px; padding: 16px; margin-bottom: 12px; border: 1px solid var(--line); }
  .form h3 { margin: 0 0 12px; font-size: 16px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .grid .full { grid-column: 1 / -1; }
  label.f { display: flex; flex-direction: column; gap: 4px; color: var(--muted); font-size: 12px; }
  input.in, select.in, textarea.in {
    background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 10px;
    padding: 8px 10px; font: inherit; width: 100%; color-scheme: dark;
  }
  textarea.in { resize: vertical; min-height: 60px; }
  input.in:focus, select.in:focus, textarea.in:focus { outline: none; border-color: var(--yellow); }
  .check-line { display: flex; align-items: center; gap: 8px; color: var(--text); font-size: 13px; }
  .form-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
  .hint { color: var(--dim); font-size: 12px; }

  .toast { position: sticky; top: 8px; z-index: 5; background: #3b1d1d; color: #fecaca; border: 1px solid var(--red-line); border-radius: 12px; padding: 8px 12px; margin-bottom: 12px; display: flex; justify-content: space-between; gap: 8px; }
  .empty { color: var(--muted); text-align: center; padding: 24px 8px; }
  .loading { color: var(--muted); text-align: center; padding: 48px 8px; }
  @media (max-width: 480px) {
    .hero-days .big { font-size: 64px; }
    .grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div id="app"><div class="loading">…</div></div>
<script>
(function () {
  "use strict";

  var state = {
    data: null,
    includeArchived: false,
    pinnedOnly: false,    // compact mode: only the pinned card (structuredContent.pinned_only)
    cat: null,
    editing: null,        // null | "new" | item id
    confirmDelete: null,  // item id awaiting delete confirmation
    busy: false,
    error: null
  };
  var tickers = [];
  var app = document.getElementById("app");

  // ---------- JSON-RPC over postMessage ----------
  var nextId = 1;
  var pending = {};
  var hasHost = window.parent && window.parent !== window;

  function send(msg) { if (hasHost) window.parent.postMessage(msg, "*"); }
  function notify(method, params) { send({ jsonrpc: "2.0", method: method, params: params || {} }); }
  function request(method, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!hasHost) { reject(new Error(t("noHost"))); return; }
      var id = nextId++;
      var timer = setTimeout(function () {
        if (pending[id]) { delete pending[id]; reject(new Error(t("timeout"))); }
      }, timeoutMs || 30000);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      send({ jsonrpc: "2.0", id: id, method: method, params: params || {} });
    });
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || msg.jsonrpc !== "2.0") return;
    if (msg.id !== undefined && msg.method === undefined) {
      var p = pending[msg.id];
      if (!p) return;
      delete pending[msg.id];
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || t("hostError")));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === "ui/notifications/tool-result") {
      handleToolResult(msg.params);
    } else if (msg.method === "ui/resource-teardown" && msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    } else if (msg.id !== undefined && msg.method) {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    }
  });

  function resultText(result) {
    var c = (result && result.content) || [];
    for (var i = 0; i < c.length; i++) if (c[i] && c[i].type === "text") return c[i].text;
    return "";
  }

  function handleToolResult(result) {
    if (!result) return;
    var sc = result.structuredContent;
    if (sc && Array.isArray(sc.milestones)) {
      state.data = sc;
      state.pinnedOnly = sc.pinned_only === true;
      if (!state.pinnedOnly) {
        state.includeArchived = !!sc.include_archived;
        if (sc.category) state.cat = sc.category;
      }
      render();
    } else if (result.isError) {
      showError(resultText(result) || t("genericError"));
    } else if (!state.data) {
      refresh();
    }
  }

  function callTool(name, args) {
    return request("tools/call", { name: name, arguments: args || {} }).then(function (res) {
      if (res && res.isError) throw new Error(resultText(res) || t("actionFailed"));
      return res;
    });
  }

  function refresh() {
    var args = state.pinnedOnly ? { pinned_only: true } : { include_archived: state.includeArchived };
    return callTool("list_milestones", args).then(function (res) {
      if (res && res.structuredContent && Array.isArray(res.structuredContent.milestones)) {
        state.data = res.structuredContent;
        state.pinnedOnly = res.structuredContent.pinned_only === true;
        render();
      }
    });
  }

  function act(promiseFn) {
    if (state.busy) return;
    state.busy = true;
    state.error = null;
    render();
    Promise.resolve()
      .then(promiseFn)
      .then(function () { return refresh(); })
      .catch(function (err) { showError(err && err.message ? err.message : String(err)); })
      .then(function () { state.busy = false; render(); });
  }

  function showError(message) { state.error = message; render(); }

  // ---------- D-Day math (mirrors src/time.ts exactly; keep in sync) ----------
  // ---------- i18n (en default, zh-TW from hostContext.locale / navigator.language) ----------
  var MESSAGES = {
    en: {
      presetCategories: ["Work", "Personal", "Health", "Travel"],
      noHost: "No MCP host found", timeout: "Timed out waiting for a response", hostError: "The host returned an error",
      genericError: "Something went wrong", actionFailed: "Operation failed",
      dismiss: "Dismiss", loading: "Loading…", openInHost: "Open this card in a client that supports MCP Apps.",
      showPinnedOnly: "Show pinned only", noPinnedTitle: "No pinned item yet",
      noPinnedHint: "Tap \u201c📌 Pin\u201d on an item below to feature it at the top of the widget",
      allDdays: "All D-Days", newDday: "+ New D-Day", emptyCategory: "No items in this category",
      emptyAll: "No items yet. Tap \u201c+ New D-Day\u201d to get started!",
      compactHint: "You have {items}. Open the full list and tap \u201c📌 Pin\u201d to show one here.",
      compactEmpty: "No items yet. Open the full list to add one.",
      viewAll: "View all", showAll: "Show all", showAllN: "Show all ({n})",
      heroTag: "📌 Pinned to widget",
      phaseCountdown: "Countdown", phaseToday: "Today", phaseMilestone: "Milestone",
      tagPinned: "📌 Widget", tagMilestone: "★ Milestone", tagArchived: "Archived",
      all: "All", hideArchived: "Hide archived", showArchived: "Show archived",
      pinned: "📌 Pinned", pin: "📌 Pin", edit: "Edit", unarchive: "Unarchive", archive: "Archive",
      confirmDelete: "Confirm delete?", del: "Delete", cancel: "Cancel",
      titlePlaceholder: "e.g. Driving test, Marathon, Moved to Tokyo",
      categoryPlaceholder: "Work, Personal, Health…", notePlaceholder: "Note (optional)",
      needTitle: "Please enter a title", needDate: "Please pick a date",
      formNew: "New D-Day", formEdit: "Edit \u201c{t}\u201d",
      fTitle: "Title", fDate: "Date", fTime: "Time (optional, defaults to 00:00)", fTz: "Time zone (IANA)",
      fCategory: "Category (optional)", fNote: "Note", fPin: "📌 Pin as the main widget item (unpins the current one)",
      ddayHint: "Future dates count down (D-N), today is D-Day, and past dates automatically become milestones (D+N).",
      create: "Create", save: "Save",
      year: "{n} year", years: "{n} years", month: "{n} month", months: "{n} months",
      day: "{n} day", days: "{n} days", item: "{n} item", items: "{n} items",
      subLeft: "{d}d {clock} left", subToday: "It's today!", subAgo: "{ymd} ago",
      weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
      monthNames: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
      date: "{w}, {mn} {d}, {y}"
    },
    "zh-TW": {
      presetCategories: ["工作", "生活", "健康", "旅行"],
      noHost: "找不到 MCP host", timeout: "等待回應逾時", hostError: "host 回傳錯誤",
      genericError: "發生錯誤", actionFailed: "操作失敗",
      dismiss: "關閉", loading: "載入中…", openInHost: "請在支援 MCP Apps 的客戶端中開啟此卡片。",
      showPinnedOnly: "只看主倒數", noPinnedTitle: "尚未釘選主項目",
      noPinnedHint: "在下方項目按「📌 釘選」即可顯示在最上方",
      allDdays: "全部 D-Day", newDday: "+ 新增 D-Day", emptyCategory: "這個分類沒有項目",
      emptyAll: "還沒有任何項目，按「+ 新增 D-Day」開始吧！",
      compactHint: "共有 {items}，到完整列表按「📌 釘選」即可顯示在這裡",
      compactEmpty: "還沒有任何項目，先到完整列表新增一個吧",
      viewAll: "查看全部", showAll: "展開全部", showAllN: "展開全部（{n}）",
      heroTag: "📌 主倒數",
      phaseCountdown: "倒數", phaseToday: "今天", phaseMilestone: "里程碑",
      tagPinned: "📌 主倒數", tagMilestone: "★ 里程碑", tagArchived: "已封存",
      all: "全部", hideArchived: "隱藏已封存", showArchived: "顯示已封存",
      pinned: "📌 已釘選", pin: "📌 釘選", edit: "編輯", unarchive: "取消封存", archive: "封存",
      confirmDelete: "確定刪除？", del: "刪除", cancel: "取消",
      titlePlaceholder: "例如：駕照路考、半程馬拉松、搬到台北",
      categoryPlaceholder: "工作、生活、健康…", notePlaceholder: "備註（可選）",
      needTitle: "請輸入標題", needDate: "請選擇日期",
      formNew: "新增 D-Day", formEdit: "編輯「{t}」",
      fTitle: "標題", fDate: "日期", fTime: "時間（可選，未填為 00:00）", fTz: "時區（IANA）",
      fCategory: "分類（可選）", fNote: "備註", fPin: "📌 釘選為主項目（會取消原本的釘選）",
      ddayHint: "未來日期倒數（D-N），當天為 D-Day，過去的日期自動成為里程碑（D+N）。",
      create: "新增", save: "儲存",
      year: "{n} 年", years: "{n} 年", month: "{n} 個月", months: "{n} 個月",
      day: "{n} 天", days: "{n} 天", item: "{n} 個項目", items: "{n} 個項目",
      subLeft: "還有 {d} 天 {clock}", subToday: "就是今天！", subAgo: "{ymd}前",
      weekdays: ["日", "一", "二", "三", "四", "五", "六"],
      monthNames: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"],
      date: "{y} 年 {mn} 月 {d} 日（週{w}）"
    }
  };
  function pickLocale(tag) { return String(tag || "").toLowerCase().indexOf("zh") === 0 ? "zh-TW" : "en"; }
  var locale = "en";
  function t(key, vars) {
    var str = MESSAGES[locale][key];
    if (str === undefined) str = MESSAGES.en[key];
    if (vars && typeof str === "string") {
      str = str.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] !== undefined ? String(vars[k]) : m; });
    }
    return str;
  }
  function count(n, one, many) { return t(n === 1 ? one : many, { n: n }); }

  var DAY = 86400000, HOUR = 3600000, MINUTE = 60000;
  var fmtCache = {};
  function zoned(epoch, tz) {
    var f = fmtCache[tz];
    if (!f) {
      try {
        f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
      } catch (e) {
        f = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
      }
      fmtCache[tz] = f;
    }
    var parts = f.formatToParts(new Date(epoch));
    var o = {};
    for (var i = 0; i < parts.length; i++) o[parts[i].type] = Number(parts[i].value);
    return { year: o.year, month: o.month, day: o.day, hour: (o.hour || 0) % 24, minute: o.minute || 0, second: o.second || 0 };
  }
  function naive(t) {
    var d = new Date(0);
    d.setUTCFullYear(t.year, t.month - 1, t.day);
    d.setUTCHours(t.hour, t.minute, t.second, 0);
    return d.getTime();
  }
  function dateOnly(t) { return { year: t.year, month: t.month, day: t.day, hour: 0, minute: 0, second: 0 }; }
  function parseYmd(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: 0, minute: 0, second: 0 } : null;
  }
  function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
  function dim(y, m) { return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]; }
  function addMonths(s, n) {
    var idx = s.year * 12 + (s.month - 1) + n;
    var y = Math.floor(idx / 12), m = idx - y * 12 + 1;
    return { year: y, month: m, day: Math.min(s.day, dim(y, m)), hour: s.hour, minute: s.minute, second: s.second };
  }
  function calDiff(s, e) {
    var eMs = naive(e);
    if (eMs < naive(s)) return { years: 0, months: 0, days: 0 };
    var total = (e.year - s.year) * 12 + (e.month - s.month);
    var a = addMonths(s, total);
    while (total > 0 && naive(a) > eMs) { total--; a = addMonths(s, total); }
    return { years: Math.floor(total / 12), months: total % 12, days: Math.floor((eMs - naive(a)) / DAY) };
  }
  function ymdText(d) {
    var head = [];
    if (d.years > 0) head.push(count(d.years, "year", "years"));
    if (d.months > 0) head.push(count(d.months, "month", "months"));
    var dayPart = count(d.days, "day", "days");
    return head.length ? head.join(" ") + " · " + dayPart : dayPart;
  }
  // Signed calendar-date difference target - today (positive = future, 0 = today, negative = past)
  function calendarDayDelta(target, today) { return Math.round((naive(dateOnly(target)) - naive(dateOnly(today))) / DAY); }
  function ddayLabel(delta) { return delta === 0 ? "D-Day" : delta > 0 ? "D-" + delta : "D+" + (-delta); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }

  function liveStatus(item, now) {
    var tz = item.timezone || "UTC";
    var today = zoned(now, tz);
    var target = parseYmd(item.target_date);
    if (!target) return { phase: item.status.phase, label: item.status.dday_label, sub: "" };
    var delta = calendarDayDelta(target, today);
    var phase = delta > 0 ? "countdown" : delta === 0 ? "today" : "milestone";
    var sub;
    if (phase === "countdown") {
      var ms = Math.max(0, item.status.target_epoch_ms - now);
      var days = Math.floor(ms / DAY), rest = ms - days * DAY;
      var h = Math.floor(rest / HOUR); rest -= h * HOUR;
      var m = Math.floor(rest / MINUTE); rest -= m * MINUTE;
      var s = Math.floor(rest / 1000);
      sub = t("subLeft", { d: days, clock: pad(h) + ":" + pad(m) + ":" + pad(s) });
    } else if (phase === "today") {
      sub = t("subToday");
    } else {
      sub = t("subAgo", { ymd: ymdText(calDiff(dateOnly(target), dateOnly(today))) });
    }
    return { phase: phase, delta: delta, label: ddayLabel(delta), sub: sub };
  }

  var PHASE_TEXT = { countdown: "phaseCountdown", today: "phaseToday", milestone: "phaseMilestone" };
  function setLocale(tag) {
    locale = pickLocale(tag);
    document.documentElement.lang = locale === "zh-TW" ? "zh-Hant-TW" : "en";
  }
  setLocale(typeof navigator !== "undefined" ? navigator.language : "");
  // Server date_text is English; other locales format the date client-side
  function dateText(it) {
    if (locale === "en") return it.status.date_text;
    var p = parseYmd(it.target_date);
    if (!p) return it.target_date || "";
    var wd = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    var base = t("date", { y: p.year, mn: t("monthNames")[p.month - 1], d: p.day, w: t("weekdays")[wd] });
    return it.target_time ? base + " " + it.target_time : base;
  }
  var PHASE_CLASS = { countdown: "down", today: "today", milestone: "up" };

  // ---------- DOM helpers ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
        else if (k === "value") el.value = v;
        else if (k === "checked") el.checked = !!v;
        else el.setAttribute(k, v === true ? "" : v);
      }
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { for (var i = 0; i < child.length; i++) append(el, child[i]); return; }
    el.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  }

  // ---------- Rendering ----------
  function render() {
    tickers = [];
    var focused = document.activeElement && document.activeElement.id ? document.activeElement.id : null;
    var formSnapshot = snapshotForm();
    app.textContent = "";
    app.className = state.data && state.pinnedOnly ? "compact" : "";

    if (state.error) {
      app.appendChild(h("div", { class: "toast", role: "alert" },
        h("span", { text: state.error }),
        h("button", { class: "x", "aria-label": t("dismiss"), onclick: function () { state.error = null; render(); } }, "×")));
    }

    if (!state.data) {
      app.appendChild(h("div", { class: "loading", text: hasHost ? t("loading") : t("openInHost") }));
      reportSize();
      return;
    }

    var items = state.data.milestones || [];
    var pinned = null;
    for (var i = 0; i < items.length; i++) if (items[i].pinned && !items[i].archived) { pinned = items[i]; break; }

    if (state.pinnedOnly) {
      app.appendChild(renderCompact(pinned));
      tick();
      reportSize();
      return;
    }

    if (pinned) {
      app.appendChild(renderHero(pinned));
      app.appendChild(h("div", { class: "compact-actions" },
        h("button", { class: "link-btn", disabled: state.busy, onclick: function () { setPinnedOnly(true); } }, t("showPinnedOnly"))));
    } else app.appendChild(h("div", { class: "hero-empty" },
      h("div", { text: t("noPinnedTitle") }),
      h("div", { class: "hint", text: t("noPinnedHint") })));

    app.appendChild(h("div", { class: "section-head" },
      h("h2", { text: t("allDdays") }),
      h("button", { class: "btn-primary", disabled: state.busy, onclick: function () { state.editing = "new"; state.confirmDelete = null; render(); } }, t("newDday"))));

    app.appendChild(renderFilters(items));

    if (state.editing === "new") app.appendChild(renderForm(null));

    var visible = items.filter(function (it) { return !state.cat || it.category === state.cat; });
    if (!visible.length) {
      app.appendChild(h("div", { class: "empty", text: items.length ? t("emptyCategory") : t("emptyAll") }));
    }
    visible.forEach(function (it) {
      app.appendChild(state.editing === it.id ? renderForm(it) : renderCard(it));
    });

    restoreForm(formSnapshot);
    if (focused) { var f = document.getElementById(focused); if (f) f.focus(); }
    tick();
    reportSize();
  }

  // Toggle compact / full mode and reload the matching data from the server
  function setPinnedOnly(on) {
    state.pinnedOnly = !!on;
    state.editing = null;
    state.confirmDelete = null;
    act(function () {});
  }

  // Compact mode: only the pinned hero plus "Show all"; a short hint when nothing is pinned
  function renderCompact(pinned) {
    if (!pinned) {
      var total = state.data.total_count || 0;
      return h("div", { class: "compact-empty" },
        h("div", { text: t("noPinnedTitle") }),
        h("div", { class: "hint", text: total ? t("compactHint", { items: count(total, "item", "items") }) : t("compactEmpty") }),
        h("div", { class: "compact-actions" },
          h("button", { class: "btn", disabled: state.busy, onclick: function () { setPinnedOnly(false); } }, t("viewAll"))));
    }
    var wrap = h("div", { class: "compact-card" }, renderHero(pinned));
    var more = state.data.total_count > 1 ? t("showAllN", { n: state.data.total_count }) : t("showAll");
    wrap.appendChild(h("div", { class: "compact-actions" },
      h("button", { class: "btn", disabled: state.busy, onclick: function () { setPinnedOnly(false); } }, more)));
    return wrap;
  }

  function renderHero(it) {
    var countWrap = h("div");
    var hero = h("div", { class: "hero" },
      h("div", { class: "hero-tag", text: t("heroTag") }),
      h("div", { class: "hero-title", text: it.title }),
      countWrap,
      h("div", { class: "hero-date", text: dateText(it) }),
      it.note ? h("div", { class: "hero-note", text: it.note }) : null);

    var lastPhase = null;
    tickers.push(function (now) {
      var st = liveStatus(it, now);
      if (st.phase !== lastPhase) {
        lastPhase = st.phase;
        countWrap.textContent = "";
        countWrap.appendChild(h("div", { class: "hero-label " + PHASE_CLASS[st.phase], text: t(PHASE_TEXT[st.phase]) }));
        countWrap.appendChild(h("div", { class: "hero-days" },
          h("span", { class: "big num" + (st.phase === "milestone" ? " up" : ""), "data-k": "label" })));
        countWrap.appendChild(h("div", { class: "hero-sub num", "data-k": "sub" }));
      }
      countWrap.querySelector("[data-k=label]").textContent = st.label;
      countWrap.querySelector("[data-k=sub]").textContent = st.sub;
    });
    return hero;
  }

  function renderFilters(items) {
    var cats = [];
    (state.data.categories || []).forEach(function (c) { if (cats.indexOf(c) < 0) cats.push(c); });
    items.forEach(function (it) { if (it.category && cats.indexOf(it.category) < 0) cats.push(it.category); });
    var row = h("div", { class: "filters" });
    if (cats.length) {
      row.appendChild(h("button", { class: "chip" + (state.cat ? "" : " on"), onclick: function () { state.cat = null; render(); } }, t("all")));
      cats.forEach(function (c) {
        row.appendChild(h("button", { class: "chip" + (state.cat === c ? " on" : ""), onclick: function () { state.cat = state.cat === c ? null : c; render(); } }, c));
      });
    }
    row.appendChild(h("button", {
      class: "chip" + (state.includeArchived ? " on" : ""),
      disabled: state.busy,
      onclick: function () { state.includeArchived = !state.includeArchived; act(function () {}); }
    }, state.includeArchived ? t("hideArchived") : t("showArchived")));
    return row;
  }

  function renderCard(it) {
    var count = h("div", { class: "card-count" });
    var tagWrap = h("span", { class: "tags" });
    var card = h("div", { class: "card" + (it.pinned ? " pinned" : "") + (it.archived ? " archived" : "") });
    var lastPhase = null;
    tickers.push(function (now) {
      var st = liveStatus(it, now);
      if (st.phase !== lastPhase) {
        lastPhase = st.phase;
        count.textContent = "";
        count.appendChild(h("div", { class: "pre " + PHASE_CLASS[st.phase], text: t(PHASE_TEXT[st.phase]) }));
        count.appendChild(h("div", { class: "days num" + (st.phase === "milestone" ? " up" : ""), "data-k": "d" }));
        count.appendChild(h("div", { class: "sub num", "data-k": "s" }));
        card.className = "card" + (it.pinned ? " pinned" : "") + (st.phase === "milestone" ? " up" : "") + (it.archived ? " archived" : "");
        tagWrap.textContent = "";
        append(tagWrap, [
          it.pinned ? h("span", { class: "tag pin", text: t("tagPinned") }) : null,
          st.phase === "milestone" ? h("span", { class: "tag up", text: t("tagMilestone") }) : null,
          it.category ? h("span", { class: "tag cat", text: it.category }) : null,
          it.archived ? h("span", { class: "tag arch", text: t("tagArchived") }) : null
        ]);
      }
      count.querySelector("[data-k=d]").textContent = st.label;
      count.querySelector("[data-k=s]").textContent = st.sub;
    });

    append(card, [
      h("div", { class: "card-main" },
        h("div", { class: "card-info" },
          h("div", { class: "card-title" }, it.title, tagWrap),
          h("div", { class: "card-date", text: dateText(it) + (it.timezone !== state.data.default_timezone ? " (" + it.timezone + ")" : "") }),
          it.note ? h("div", { class: "card-note", text: it.note }) : null),
        count),
      renderActions(it)
    ]);
    return card;
  }

  function renderActions(it) {
    var confirming = state.confirmDelete === it.id;
    return h("div", { class: "actions" },
      it.archived ? null : h("button", {
        class: "btn" + (it.pinned ? " pin-on" : ""), disabled: state.busy,
        onclick: function () { act(function () { return callTool("update_milestone", { id: it.id, pinned: !it.pinned }); }); }
      }, it.pinned ? t("pinned") : t("pin")),
      h("button", { class: "btn", disabled: state.busy, onclick: function () { state.editing = it.id; state.confirmDelete = null; render(); } }, t("edit")),
      h("button", {
        class: "btn", disabled: state.busy,
        onclick: function () { act(function () { return callTool("update_milestone", { id: it.id, archived: !it.archived }); }); }
      }, it.archived ? t("unarchive") : t("archive")),
      h("button", {
        class: "btn danger" + (confirming ? " confirm" : ""), disabled: state.busy,
        onclick: function () {
          if (!confirming) { state.confirmDelete = it.id; render(); return; }
          state.confirmDelete = null;
          act(function () { return callTool("delete_milestone", { id: it.id }); });
        }
      }, confirming ? t("confirmDelete") : t("del")),
      confirming ? h("button", { class: "btn", onclick: function () { state.confirmDelete = null; render(); } }, t("cancel")) : null);
  }

  function field(label, control, full) {
    return h("label", { class: "f" + (full ? " full" : "") }, h("span", { text: label }), control);
  }

  function renderForm(it) {
    var isNew = !it;
    var tzDefault = state.data.default_timezone || "UTC";
    var title = h("input", { class: "in", id: "f-title", maxlength: "200", required: true, placeholder: t("titlePlaceholder"), value: it ? it.title : "" });
    var date = h("input", { class: "in", id: "f-date", type: "date", required: true, value: it ? it.target_date : "" });
    var time = h("input", { class: "in", id: "f-time", type: "time", value: it && it.target_time ? it.target_time : "" });
    var tz = h("input", { class: "in", id: "f-tz", placeholder: tzDefault, value: it ? it.timezone : tzDefault });
    var cats = t("presetCategories").slice();
    (state.data.categories || []).forEach(function (c) { if (cats.indexOf(c) < 0) cats.push(c); });
    var listId = "cat-list";
    var datalist = h("datalist", { id: listId });
    cats.forEach(function (c) { datalist.appendChild(h("option", { value: c })); });
    var category = h("input", { class: "in", id: "f-cat", list: listId, maxlength: "50", placeholder: t("categoryPlaceholder"), value: it && it.category ? it.category : "" });
    var note = h("textarea", { class: "in", id: "f-note", maxlength: "1000", placeholder: t("notePlaceholder") });
    note.value = it && it.note ? it.note : "";
    var pin = h("input", { type: "checkbox", id: "f-pin", checked: it ? it.pinned : false });

    function save(e) {
      e.preventDefault();
      var ttl = title.value.trim();
      if (!ttl) { showError(t("needTitle")); return; }
      if (!date.value) { showError(t("needDate")); return; }
      var tzv = tz.value.trim() || tzDefault;
      var args;
      if (isNew) {
        args = { title: ttl, target_date: date.value, timezone: tzv, pinned: pin.checked };
        if (time.value) args.target_time = time.value;
        if (category.value.trim()) args.category = category.value.trim();
        if (note.value.trim()) args.note = note.value.trim();
      } else {
        args = {
          id: it.id, title: ttl, target_date: date.value, target_time: time.value || "",
          timezone: tzv, category: category.value.trim() || null, note: note.value.trim() || null
        };
        if (pin.checked !== it.pinned) args.pinned = pin.checked;
      }
      state.editing = null;
      act(function () { return callTool(isNew ? "create_milestone" : "update_milestone", args); });
    }

    return h("form", { class: "form", onsubmit: save, "data-form": isNew ? "new" : String(it.id) },
      h("h3", { text: isNew ? t("formNew") : t("formEdit", { t: it.title }) }),
      h("div", { class: "grid" },
        field(t("fTitle"), title, true),
        field(t("fDate"), date),
        field(t("fTime"), time),
        field(t("fTz"), tz),
        field(t("fCategory"), category),
        datalist,
        field(t("fNote"), note, true),
        h("label", { class: "check-line full" }, pin, h("span", { text: t("fPin") }))),
      h("div", { class: "hint", text: t("ddayHint") }),
      h("div", { class: "form-actions" },
        h("button", { type: "button", class: "btn", onclick: function () { state.editing = null; render(); } }, t("cancel")),
        h("button", { type: "submit", class: "btn-primary", disabled: state.busy }, isNew ? t("create") : t("save"))));
  }

  // Preserve unsent form input across re-renders
  function snapshotForm() {
    var form = app.querySelector("form[data-form]");
    if (!form) return null;
    var snap = { key: form.getAttribute("data-form"), values: {} };
    var els = form.querySelectorAll("input, select, textarea");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el.id) continue;
      snap.values[el.id] = el.type === "checkbox" ? el.checked : el.value;
    }
    return snap;
  }
  function restoreForm(snap) {
    if (!snap) return;
    var form = app.querySelector("form[data-form]");
    if (!form || form.getAttribute("data-form") !== snap.key) return;
    for (var id in snap.values) {
      var el = document.getElementById(id);
      if (!el) continue;
      if (el.type === "checkbox") el.checked = snap.values[id]; else el.value = snap.values[id];
    }
  }

  function tick() {
    var now = Date.now();
    for (var i = 0; i < tickers.length; i++) {
      try { tickers[i](now); } catch (e) { /* one item failing must not break the others */ }
    }
  }
  setInterval(tick, 1000);

  // ---------- Height reporting ----------
  var lastHeight = 0;
  function reportSize() {
    var height = Math.ceil(document.documentElement.scrollHeight);
    if (height === lastHeight) return;
    lastHeight = height;
    notify("ui/notifications/size-changed", { width: Math.ceil(document.documentElement.scrollWidth), height: height });
  }
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(reportSize).observe(document.body);

  // ---------- Init ----------
  render();
  if (hasHost) {
    request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo: { name: "milestones-mcp", version: "__APP_VERSION__" },
      appCapabilities: {}
    }, 10000).then(function (res) {
      var hc = res && res.hostContext;
      if (hc && hc.locale) { setLocale(hc.locale); render(); }
      notify("ui/notifications/initialized", {});
    }).catch(function () {
      notify("ui/notifications/initialized", {});
    }).then(function () {
      // Load once if the host never pushes a tool-result
      setTimeout(function () { if (!state.data) refresh().catch(function (err) { showError(err.message); }); }, 1500);
    });
  }
})();
</script>
</body>
</html>
`;

export const APP_HTML: string = TEMPLATE.replace("__APP_VERSION__", pkg.version);
