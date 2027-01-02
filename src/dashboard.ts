/**
 * GET /dashboard: read-only web view of every Day Count. The pinned item is a flip clock, the rest
 * are calendar pages; selecting one opens its details. Archived items stay hidden until asked for.
 * A static page (inline CSS/JS, CSP-nonced) that fetches GET /dashboard/api/day-counts.
 * Both routes sit behind Cloudflare Access and are re-verified in the Worker (src/access.ts).
 *
 * The page script is inside String.raw: no backticks or dollar-brace sequences in it.
 */
import { listDayCounts } from "./db.ts";
import { sortDayCounts, toDayCountView, type DayCountView } from "./server.ts";
import { SHARED_CSS, SHARED_JS } from "./ui-shared.ts";

export interface DashboardData {
  /** Every item in display order, archived ones last. */
  day_counts: DayCountView[];
}

export async function buildDashboardData(db: D1Database, userId: string, nowMs: number = Date.now()): Promise<DashboardData> {
  const rows = await listDayCounts(db, userId, { includeArchived: true });
  return { day_counts: sortDayCounts(rows.map((r) => toDayCountView(r, nowMs))) };
}

const TEMPLATE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>Day Count</title>
<script nonce="__NONCE__">try { if (localStorage.getItem("day-count-theme") === "dark") document.documentElement.setAttribute("data-theme", "dark"); } catch (e) {}</script>
<style nonce="__NONCE__">
/*__SHARED_CSS__*/
  body { background: var(--bg); }
  main { max-width: 760px; margin: 0 auto; padding: 28px 20px 48px; }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 20px; }
  h1 { font-size: 26px; letter-spacing: -0.02em; margin: 0; }
  h2 { font-size: 14px; color: var(--muted); margin: 28px 0 12px; }
  .actions { display: flex; gap: 8px; }
  .toggle { border: 1px solid var(--line); background: var(--surface); border-radius: 999px; padding: 6px 14px; min-height: 36px; font-size: 13px; cursor: pointer; }
  .toggle[aria-pressed="true"] { background: var(--text); border-color: var(--text); color: var(--bg); }
  .pages { grid-template-columns: repeat(auto-fill, minmax(155px, 1fr)); }
  .flip + .pages { margin-top: 14px; }
  button.flip, button.page { cursor: pointer; }
  button.page:hover { border-color: var(--muted); }
  .archived .page { opacity: 0.7; }
  dialog { width: min(420px, calc(100vw - 32px)); border: 1px solid var(--line); border-radius: 20px; padding: 24px; background: var(--surface); color: var(--text); }
  dialog::backdrop { background: rgba(0, 0, 0, 0.45); }
  dialog h3 { font-size: 20px; margin: 0; overflow-wrap: anywhere; }
  dialog .big { font-size: 32px; font-weight: 800; line-height: 1.3; margin: 4px 0; }
  dialog p { margin: 0; }
  dialog .meta { color: var(--muted); font-size: 13px; }
  dialog .note { margin-top: 16px; white-space: pre-wrap; overflow-wrap: anywhere; }
  dialog .toggle { margin-top: 20px; }
</style>
</head>
<body>
<main>
  <header>
    <h1>Day Count</h1>
    <div class="actions">
      <button type="button" class="toggle" id="archived" aria-pressed="false"></button>
      <button type="button" class="toggle" id="theme"></button>
    </div>
  </header>
  <div id="list"></div>
  <div id="archived-list"></div>
</main>
<dialog id="detail" aria-labelledby="detail-title"></dialog>
<script nonce="__NONCE__">
(function () {
  "use strict";
/*__SHARED_JS__*/
  setLocale(navigator.language);
  var items = [], showArchived = false;
  var list = document.getElementById("list"), detail = document.getElementById("detail");
  var archivedBtn = document.getElementById("archived"), themeBtn = document.getElementById("theme");

  function openable(el, item) {
    el.type = "button";
    el.addEventListener("click", function () { openDetail(item); });
    return el;
  }
  function pages(group, cls) {
    var grid = h("div", cls);
    group.forEach(function (m) { grid.appendChild(openable(calendarPage(m, "button"), m)); });
    return grid;
  }
  function render() {
    var active = items.filter(function (m) { return !m.archived; });
    var pinned = active.filter(function (m) { return m.pinned; })[0];
    var others = active.filter(function (m) { return m !== pinned; });
    list.textContent = "";
    if (!active.length) list.appendChild(h("div", "empty", t("emptyAll")));
    if (pinned) list.appendChild(openable(flipClock(pinned, "button"), pinned));
    if (others.length) list.appendChild(pages(others, "pages"));
    renderArchived();
  }
  // Separate, so toggling it does not replay the flip animation above
  function renderArchived() {
    var box = document.getElementById("archived-list");
    box.textContent = "";
    if (!showArchived) return;
    var archived = items.filter(function (m) { return m.archived; });
    box.appendChild(h("h2", "", t("archived")));
    box.appendChild(archived.length ? pages(archived, "pages archived") : h("div", "empty", t("archivedEmpty")));
  }

  function openDetail(item) {
    detail.textContent = "";
    var title = h("h3", "", item.title);
    title.id = "detail-title";
    detail.appendChild(title);
    detail.appendChild(h("p", "big", labelText(liveStatus(item, Date.now()))));
    detail.appendChild(h("p", "meta", dateText(item)));
    if (item.category) detail.appendChild(h("p", "meta", t("category") + ": " + item.category));
    detail.appendChild(h("p", "meta", t("timezone") + ": " + item.timezone));
    if (item.note) detail.appendChild(h("p", "note", item.note));
    var close = h("button", "toggle", t("close"));
    close.type = "button";
    close.addEventListener("click", function () { detail.close(); });
    detail.appendChild(close);
    detail.showModal();
  }
  // A click on the backdrop lands on the dialog element itself, outside its box
  detail.addEventListener("click", function (e) {
    var r = detail.getBoundingClientRect();
    if (e.target === detail && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) detail.close();
  });

  archivedBtn.textContent = t("showArchived");
  archivedBtn.addEventListener("click", function () {
    showArchived = !showArchived;
    archivedBtn.setAttribute("aria-pressed", String(showArchived));
    renderArchived();
  });

  function isDark() { return document.documentElement.getAttribute("data-theme") === "dark"; }
  function themeLabel() { themeBtn.textContent = isDark() ? t("light") : t("dark"); }
  themeBtn.addEventListener("click", function () {
    var next = isDark() ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("day-count-theme", next); } catch (e) {}
    themeLabel();
  });
  themeLabel();

  list.appendChild(h("div", "loading", t("loading")));
  fetch("/dashboard/api/day-counts", { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (d) { items = d.day_counts; render(); watchDays(function () { return items; }, render); })
    .catch(function (err) {
      console.error(err);
      list.textContent = "";
      list.appendChild(h("div", "error", t("loadFailed")));
    });
})();
</script>
</body>
</html>
`;

// Function replacers: the inserted text must not be scanned for replacement patterns
const PAGE = TEMPLATE.replace("/*__SHARED_CSS__*/", () => SHARED_CSS).replace("/*__SHARED_JS__*/", () => SHARED_JS);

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
