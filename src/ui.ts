/**
 * ui://milestones/app.html: the slim, glance-only MCP Apps card (pinned item, next 3, counts,
 * and an "Open full view" link to GET /dashboard). Read-only; editing happens via tools. (fully self-contained, no external CDN).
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
import { UI_THEME_CSS } from "./ui-theme.ts";

const TEMPLATE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>D-Day Countdowns &amp; Milestones</title>
<style>
/*__UI_THEME__*/
  #app { max-width: 520px; margin: 0 auto; padding: var(--space-3); }
  body { background: transparent; }
  .card { padding: var(--space-4); }
  .hero { text-align: center; }
  .hero-tag { color: var(--muted); font-size: var(--text-xs); letter-spacing: 0.04em; }
  .hero-title { font-size: var(--text-lg); font-weight: 800; margin: var(--space-1) 0 0; word-break: break-word; }
  .hero-label { display: inline-block; margin-top: var(--space-1); font-size: var(--text-xs); font-weight: 700; padding: 2px 10px; border-radius: 999px; color: var(--accent-contrast); background: var(--accent); }
  .hero-days .big { font-size: 56px; font-weight: 900; line-height: 1.05; letter-spacing: -0.02em; }
  .hero-sub { font-size: var(--text-md); font-weight: 600; color: var(--muted); }
  .hero-date { color: var(--dim); font-size: var(--text-sm); margin-top: var(--space-1); }
  .next { margin-top: var(--space-4); border-top: 1px solid var(--line); padding-top: var(--space-3); }
  .next h2 { font-size: var(--text-xs); font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; margin: 0 0 var(--space-2); }
  .row { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-3); padding: 6px 0; }
  .row + .row { border-top: 1px solid var(--line); }
  .row-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .row-count { flex-shrink: 0; text-align: right; font-weight: 800; }
  .row-count .pre { font-size: 11px; color: var(--accent); margin-right: var(--space-1); }
  .stats { display: flex; justify-content: center; gap: var(--space-4); margin-top: var(--space-3); font-size: var(--text-xs); color: var(--muted); }
  .foot { display: flex; justify-content: center; margin-top: var(--space-4); }
  .foot .btn-link { width: 100%; }
  .empty, .loading { color: var(--muted); text-align: center; padding: var(--space-2) 0; }
  .toast { color: var(--warn); font-size: var(--text-sm); margin-bottom: var(--space-2); }
  @media (max-width: 380px) { .hero-days .big { font-size: 44px; } }
</style>
</head>
<body>
<div id="app"><div class="loading">…</div></div>
<script>
(function () {
  "use strict";

  var state = { data: null, error: null };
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
    return callTool("list_milestones", { pinned_only: true }).then(function (res) {
      if (res && res.structuredContent && Array.isArray(res.structuredContent.milestones)) {
        state.data = res.structuredContent;
        render();
      }
    });
  }

  function showError(message) { state.error = message; render(); }

  // ---------- D-Day math (mirrors src/time.ts exactly; keep in sync) ----------
  // ---------- i18n (en default, zh-TW from hostContext.locale / navigator.language) ----------
  var MESSAGES = {
    en: {
      noHost: "No MCP host found", timeout: "Timed out waiting for a response", hostError: "The host returned an error",
      genericError: "Something went wrong", actionFailed: "Operation failed",
      loading: "Loading…", openInHost: "Open this card in a client that supports MCP Apps.",
      noPinnedTitle: "Nothing pinned yet", heroTag: "Pinned",
      nextUp: "Next up", nothingUpcoming: "Nothing upcoming.", emptyAll: "No D-Days yet.",
      openFull: "Open full view", allDdays: "All D-Days",
      statUpcoming: "{n} upcoming", statPast: "{n} past",
      phaseCountdown: "Countdown", phaseToday: "Today", phaseMilestone: "Milestone",
      year: "{n} year", years: "{n} years", month: "{n} month", months: "{n} months",
      day: "{n} day", days: "{n} days",
      subLeft: "{d}d {clock} left", subToday: "It's today!", subAgo: "{ymd} ago",
      weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
      monthNames: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
      date: "{w}, {mn} {d}, {y}"
    },
    "zh-TW": {
      noHost: "找不到 MCP host", timeout: "等待回應逾時", hostError: "host 回傳錯誤",
      genericError: "發生錯誤", actionFailed: "操作失敗",
      loading: "載入中…", openInHost: "請在支援 MCP Apps 的客戶端中開啟此卡片。",
      noPinnedTitle: "尚未釘選項目", heroTag: "已釘選",
      nextUp: "接下來", nothingUpcoming: "沒有即將到來的項目。", emptyAll: "還沒有任何 D-Day。",
      openFull: "開啟完整檢視", allDdays: "全部 D-Day",
      statUpcoming: "{n} 個即將到來", statPast: "{n} 個已過",
      phaseCountdown: "倒數", phaseToday: "今天", phaseMilestone: "里程碑",
      year: "{n} 年", years: "{n} 年", month: "{n} 個月", months: "{n} 個月",
      day: "{n} 天", days: "{n} 天",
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

  // ---------- Rendering (glance-only: pinned + next up + link to /dashboard) ----------
  function render() {
    tickers = [];
    app.textContent = "";
    var card = h("div", { class: "card glass" });
    app.appendChild(card);
    if (state.error) card.appendChild(h("div", { class: "toast", role: "alert", text: state.error }));
    if (!state.data) {
      card.appendChild(h("div", { class: "loading", text: hasHost ? t("loading") : t("openInHost") }));
      reportSize();
      return;
    }
    var sum = state.data.card || { pinned: null, next: [], upcoming_count: 0, past_count: 0 };
    if (sum.pinned) card.appendChild(renderHero(sum.pinned));
    else card.appendChild(h("div", { class: "empty", text: sum.upcoming_count + sum.past_count ? t("noPinnedTitle") : t("emptyAll") }));

    var next = h("section", { class: "next" }, h("h2", { text: t("nextUp") }));
    if (!sum.next.length) next.appendChild(h("div", { class: "empty", text: t("nothingUpcoming") }));
    sum.next.forEach(function (it) { next.appendChild(renderRow(it)); });
    card.appendChild(next);

    card.appendChild(h("div", { class: "stats num" },
      h("span", { text: t("statUpcoming", { n: sum.upcoming_count }) }),
      h("span", { text: t("statPast", { n: sum.past_count }) })));

    var url = state.data.dashboard_url;
    if (url) {
      card.appendChild(h("div", { class: "foot" },
        h("a", { class: "btn-link", href: url, target: "_blank", rel: "noopener", title: t("allDdays"), onclick: function (e) { openLink(e, url); } }, t("openFull"))));
    }
    tick();
    reportSize();
  }

  function openLink(e, url) {
    if (!hasHost) return;
    e.preventDefault();
    request("ui/open-link", { url: url }, 5000).catch(function () { window.open(url, "_blank", "noopener"); });
  }

  function renderHero(it) {
    var countWrap = h("div");
    var hero = h("div", { class: "hero" },
      h("div", { class: "hero-tag", text: t("heroTag") }),
      h("div", { class: "hero-title", text: it.title }),
      countWrap,
      h("div", { class: "hero-date", text: dateText(it) }));
    var lastPhase = null;
    tickers.push(function (now) {
      var st = liveStatus(it, now);
      if (st.phase !== lastPhase) {
        lastPhase = st.phase;
        countWrap.textContent = "";
        if (st.phase === "today") countWrap.appendChild(h("div", { class: "hero-label", text: t("phaseToday") }));
        countWrap.appendChild(h("div", { class: "hero-days" }, h("span", { class: "big num", "data-k": "label" })));
        countWrap.appendChild(h("div", { class: "hero-sub num", "data-k": "sub" }));
      }
      countWrap.querySelector("[data-k=label]").textContent = st.label;
      countWrap.querySelector("[data-k=sub]").textContent = st.sub;
    });
    return hero;
  }

  function renderRow(it) {
    var count = h("div", { class: "row-count num" });
    var lastPhase = null;
    tickers.push(function (now) {
      var st = liveStatus(it, now);
      if (st.phase !== lastPhase) {
        lastPhase = st.phase;
        count.textContent = "";
        if (st.phase === "today") count.appendChild(h("span", { class: "pre", text: t("phaseToday") }));
        count.appendChild(h("span", { "data-k": "d" }));
      }
      count.querySelector("[data-k=d]").textContent = st.label;
    });
    return h("div", { class: "row" }, h("div", { class: "row-title", title: it.title, text: it.title }), count);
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

export const APP_HTML: string = TEMPLATE.replace("/*__UI_THEME__*/", UI_THEME_CSS).replace("__APP_VERSION__", pkg.version);
