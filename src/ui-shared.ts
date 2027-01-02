/**
 * Shared by the chat card (src/ui.ts) and the dashboard (src/dashboard.ts): colours, the two
 * count styles and the browser-side day math.
 *   - a calendar page (.page): every item on the card, and all but the pinned one on the dashboard
 *   - flip-clock tiles (.flip): the pinned item on the dashboard, and an option on the card
 *
 * Both strings are embedded in inline <style>/<script> blocks, so they must not contain
 * backticks or dollar-brace sequences. The dashboard CSP forbids style="" attributes;
 * set styles through el.style instead.
 */
export const SHARED_CSS = String.raw`
  :root {
    color-scheme: light;
    --font: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", "Helvetica Neue", Arial, sans-serif;
    --bg: #f7f5f1; --surface: #ffffff; --line: #e7e3dc;
    --text: #111111; --muted: #6b6b6b; --error: #b42318;
    --countdown: #2563c9; --today: #111111; --day-n: #b8560f;  /* page headers, white text */
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: #141312; --surface: #22211f; --line: #35322e;
    --text: #f4f2ee; --muted: #a8a49c; --error: #ff9b8f;
    --today: #57534c;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { color: var(--text); font: 14px/1.5 var(--font); -webkit-font-smoothing: antialiased; }
  button { font: inherit; color: inherit; }
  :focus-visible { outline: 2px solid var(--countdown); outline-offset: 2px; }
  .empty, .loading, .error { color: var(--muted); text-align: center; padding: 20px 0; }
  .error { color: var(--error); }

  /* Flip clock */
  .flip {
    display: block; width: 100%; border: 0; border-radius: 20px; padding: 20px 16px 22px; text-align: center;
    background: #22211f; color: #f4f2ee; container-type: inline-size;
  }
  .flip-title { display: block; font-size: 18px; font-weight: 700; overflow-wrap: anywhere; }
  .flip-date { display: block; font-size: 13px; color: #b9b5ad; }
  .flip-count { display: flex; align-items: center; justify-content: center; gap: 10px; margin-top: 14px; font-size: 16px; }
  /* --n: number of tiles; they shrink together so long numbers still fit */
  .flip-tiles { display: flex; gap: 5px; font-size: min(104px, calc((100cqw - 130px) / var(--n, 3) / 1.08)); }
  .tile {
    position: relative; display: flex; align-items: center; justify-content: center; min-width: 1.02em; height: 1.44em; padding: 0 0.08em;
    border-radius: 0.13em; background: linear-gradient(#3b3935 50%, #32302d 50%); line-height: 1; font-weight: 800; font-variant-numeric: tabular-nums;
    transform-origin: 50% 50%; animation: flip-in 0.45s ease-out backwards;
  }
  .tile::after { content: ""; position: absolute; left: 0; right: 0; top: 50%; height: 2px; margin-top: -1px; background: #111111; }
  @keyframes flip-in { from { transform: perspective(600px) rotateX(-90deg); } to { transform: none; } }
  @media (prefers-reduced-motion: reduce) { .tile { animation: none; } }

  /* Calendar page */
  .pages { display: grid; gap: 12px; }
  .page {
    display: flex; flex-direction: column; width: 100%; min-width: 0; padding: 0 0 14px; overflow: hidden; text-align: center; container-type: inline-size;
    background: var(--surface); border: 1px solid var(--line); border-radius: 16px;
  }
  .page-title { display: block; padding: 8px 10px; color: #ffffff; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; background: var(--countdown); }
  .page.today .page-title { background: var(--today); }
  .page.day_n .page-title { background: var(--day-n); }
  .page-num { display: block; margin: 20px 0 8px; font-size: min(48px, 27cqw); line-height: 1; font-weight: 800; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .page-unit { display: block; }
  .page-date { display: block; padding: 0 6px; font-size: 12px; color: var(--muted); }
`;

export const SHARED_JS = String.raw`
  // ---------- i18n (en default, zh-TW for any zh locale) ----------
  var MESSAGES = {
    en: {
      noHost: "No MCP host found", timeout: "Timed out waiting for a response", hostError: "The host returned an error",
      genericError: "Something went wrong", actionFailed: "Operation failed",
      loading: "Loading…", openInHost: "Open this card in a client that supports MCP Apps.",
      loadFailed: "Could not load your Day Counts. Reload to try again.",
      emptyAll: "No Day Counts yet.", noMatch: "Nothing to show here.",
      created: "Added", updated: "Updated", deleted: "Deleted", openFull: "View all ({n})", useFlip: "Flip clock", useCalendar: "Calendar",
      edit: "Edit", pickOne: "Choose one to edit", cancel: "Cancel", save: "Save", saving: "Saving…", saveFailed: "Not saved: {m}",
      fieldTitle: "Name", fieldDate: "Date", fieldNote: "Note", fieldPinned: "Pin to the front", needTitle: "Enter a name.", needDate: "Choose a date.",
      archivedEmpty: "Nothing is archived.",
      showArchived: "Show archived", archived: "Archived", dark: "Dark", light: "Light", close: "Close",
      category: "Category", timezone: "Time zone",
      labelLeft: "{n} days left", labelLeft1: "1 day left", labelToday: "Today", labelDay: "Day {n}",
      preLeft: "", sufLeft: "days left", sufLeft1: "day left", preDay: "Day", sufDay: "",
      unitLeft: "days left", unitLeft1: "day left", unitToday: "it's today", unitDay: "days and counting",
      todayTiles: ["Today"],
      weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
      monthNames: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
      date: "{w}, {mn} {d}, {y}"
    },
    "zh-TW": {
      noHost: "找不到 MCP host", timeout: "等待回應逾時", hostError: "host 回傳錯誤",
      genericError: "發生錯誤", actionFailed: "操作失敗",
      loading: "載入中…", openInHost: "請在支援 MCP Apps 的客戶端中開啟此卡片。",
      loadFailed: "無法載入資料，請重新整理再試一次。",
      emptyAll: "還沒有任何日子。", noMatch: "沒有符合的日子。",
      created: "已新增", updated: "已更新", deleted: "已刪除", openFull: "查看全部（{n}）", useFlip: "翻頁鐘", useCalendar: "日曆",
      edit: "編輯", pickOne: "選擇要編輯的日子", cancel: "取消", save: "儲存", saving: "儲存中…", saveFailed: "沒有儲存：{m}",
      fieldTitle: "名稱", fieldDate: "日期", fieldNote: "備註", fieldPinned: "置頂", needTitle: "請輸入名稱。", needDate: "請選擇日期。",
      archivedEmpty: "沒有封存的日子。",
      showArchived: "顯示封存", archived: "封存", dark: "深色", light: "淺色", close: "關閉",
      category: "分類", timezone: "時區",
      labelLeft: "還有 {n} 天", labelLeft1: "還有 1 天", labelToday: "今日", labelDay: "第 {n} 天",
      preLeft: "還有", sufLeft: "天", sufLeft1: "天", preDay: "第", sufDay: "天",
      unitLeft: "還有幾天", unitLeft1: "還有幾天", unitToday: "就是今天", unitDay: "第幾天",
      todayTiles: ["今", "日"],
      weekdays: ["日", "一", "二", "三", "四", "五", "六"],
      monthNames: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"],
      date: "{y} 年 {mn} 月 {d} 日（{w}）"
    }
  };
  var locale = "en";
  function setLocale(tag) {
    locale = String(tag || "").toLowerCase().indexOf("zh") === 0 ? "zh-TW" : "en";
    document.documentElement.lang = locale === "zh-TW" ? "zh-Hant-TW" : "en";
  }
  function t(key, vars) {
    var str = MESSAGES[locale][key];
    if (vars && typeof str === "string") {
      str = str.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] !== undefined ? String(vars[k]) : m; });
    }
    return str;
  }

  // ---------- Day math (mirrors src/time.ts; keep in sync) ----------
  var fmtCache = {};
  function todayMs(now, tz) {
    var f = fmtCache[tz];
    if (!f) {
      var opts = { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" };
      try { f = new Intl.DateTimeFormat("en-US", opts); }
      catch (e) { opts.timeZone = "UTC"; f = new Intl.DateTimeFormat("en-US", opts); }
      fmtCache[tz] = f;
    }
    var o = {};
    f.formatToParts(new Date(now)).forEach(function (p) { o[p.type] = Number(p.value); });
    return dateMs(o.year, o.month, o.day);
  }
  function dateMs(y, m, d) { var x = new Date(0); x.setUTCFullYear(y, m - 1, d); return x.getTime(); }
  function parseYmd(s) { var p = s.split("-").map(Number); return dateMs(p[0], p[1], p[2]); }
  function liveStatus(item, now) {
    var delta = Math.round((parseYmd(item.date) - todayMs(now, item.timezone || "UTC")) / 86400000);
    if (delta > 0) return { phase: "countdown", count: delta };
    if (delta === 0) return { phase: "today", count: 0 };
    return { phase: "day_n", count: 1 - delta };
  }

  // ---------- Text ----------
  function labelText(st) {
    if (st.phase === "today") return t("labelToday");
    if (st.phase === "day_n") return t("labelDay", { n: st.count });
    return t(st.count === 1 ? "labelLeft1" : "labelLeft", { n: st.count });
  }
  function dateText(item) {
    var d = new Date(parseYmd(item.date));
    return t("date", { y: d.getUTCFullYear(), mn: t("monthNames")[d.getUTCMonth()], d: d.getUTCDate(), w: t("weekdays")[d.getUTCDay()] });
  }

  // ---------- DOM ----------
  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }
  function named(el, item, st) {
    el.setAttribute("aria-label", item.title + ", " + labelText(st) + ", " + dateText(item));
    return el;
  }
  function flipClock(item, tag) {
    var st = liveStatus(item, Date.now());
    var el = named(h(tag, "flip"), item, st);
    el.appendChild(h("span", "flip-title", item.title));
    el.appendChild(h("span", "flip-date", dateText(item)));
    var row = h("span", "flip-count");
    var left = st.phase === "countdown", today = st.phase === "today";
    var pre = today ? "" : t(left ? "preLeft" : "preDay");
    var suf = today ? "" : t(left ? (st.count === 1 ? "sufLeft1" : "sufLeft") : "sufDay");
    if (pre) row.appendChild(h("span", "", pre));
    var tiles = h("span", "flip-tiles");
    var chars = today ? t("todayTiles") : String(st.count).split("");
    tiles.style.setProperty("--n", today && chars.length === 1 ? 3 : chars.length);
    chars.forEach(function (c, i) {
      var tile = h("span", "tile", c);
      tile.style.animationDelay = i * 70 + "ms";
      tiles.appendChild(tile);
    });
    row.appendChild(tiles);
    if (suf) row.appendChild(h("span", "", suf));
    el.appendChild(row);
    return el;
  }
  function calendarPage(item, tag) {
    var st = liveStatus(item, Date.now());
    var el = named(h(tag, "page " + st.phase), item, st);
    el.title = item.title;
    el.appendChild(h("span", "page-title", item.title));
    el.appendChild(h("span", "page-num", st.phase === "today" ? t("labelToday") : st.count));
    el.appendChild(h("span", "page-unit", t(st.phase === "today" ? "unitToday" : st.phase === "day_n" ? "unitDay" : st.count === 1 ? "unitLeft1" : "unitLeft")));
    el.appendChild(h("span", "page-date", item.date + (item.archived ? " · " + t("archived") : "")));
    return el;
  }
  // Re-render when any item's number changes (local midnight), not every second
  function watchDays(getItems, render) {
    var last = "";
    setInterval(function () {
      var now = Date.now();
      var key = getItems().map(function (m) { var s = liveStatus(m, now); return m.id + s.phase + s.count; }).join();
      if (last && key !== last) render();
      last = key;
    }, 15000);
  }
`;
