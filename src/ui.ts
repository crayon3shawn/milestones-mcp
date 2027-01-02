/**
 * ui://day-count/app.html: the glance-only MCP Apps card. It shows an overview,
 * the items the user asked for, or the item a tool has just changed, all as calendar pages,
 * plus a link to GET /dashboard. The first item can be switched to a flip clock (button or card_style). Read-only; editing happens via tools.
 * Self-contained, no external CDN. Talks to the host over postMessage JSON-RPC:
 *   ui/initialize -> ui/notifications/initialized, receives ui/notifications/tool-result,
 *   calls tools via tools/call, reports height via ui/notifications/size-changed.
 *
 * The HTML is wrapped in String.raw, so the inline script must not use
 * backticks or a dollar sign followed by an opening brace.
 */
import pkg from "../package.json" with { type: "json" };
import { SHARED_CSS, SHARED_JS } from "./ui-shared.ts";

const TEMPLATE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Day Count</title>
<style>
/*__SHARED_CSS__*/
  #app { max-width: 520px; margin: 0 auto; padding: 12px; }
  .change { display: table; margin: 0 auto 10px; padding: 2px 12px; border-radius: 999px; background: var(--text); color: var(--bg); font-size: 13px; font-weight: 600; }
  .deleted .flip, .deleted .page { opacity: 0.55; }
  .deleted .flip-title, .deleted .page-title { text-decoration: line-through; }
  .pages { grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); }
  .pages.n3 { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .pages.n4 { grid-template-columns: 1fr 1fr; }
  .flip + .pages { margin-top: 12px; }
  .page-num { font-size: min(38px, 27cqw); }
  .page:only-child .page-num { font-size: min(72px, 27cqw); }
  .foot { display: flex; gap: 8px; margin-top: 12px; }
  .foot > * { flex: 1; padding: 9px 12px; font-size: 14px; cursor: pointer; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--text); font-weight: 600; text-align: center; text-decoration: none; }
</style>
</head>
<body>
<div id="app"></div>
<script>
(function () {
  "use strict";
/*__SHARED_JS__*/
  var state = { data: null, error: null };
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
    } else if (msg.method === "ui/notifications/tool-input") {
      state.awaitingResult = true;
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
    if (sc && sc.card) {
      state.data = sc;
      state.flip = sc.card_style === "flip";
      state.error = null;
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
    return callTool("list_day_counts", {}).then(handleToolResult);
  }

  function showError(message) { state.error = message; render(); }

  // ---------- Rendering ----------
  function render() {
    app.textContent = "";
    if (state.error) {
      var err = h("div", "error", state.error);
      err.setAttribute("role", "alert");
      app.appendChild(err);
    }
    if (!state.data) {
      if (!state.error) app.appendChild(h("div", "loading", hasHost ? t("loading") : t("openInHost")));
      reportSize();
      return;
    }
    var card = state.data.card;
    app.className = card.change || "";
    if (card.change) app.appendChild(h("div", "change", t(card.change)));
    if (!card.pinned && !card.others.length) app.appendChild(h("div", "empty", t(card.total ? "noMatch" : "emptyAll")));
    var items = (card.pinned ? [card.pinned] : []).concat(card.others);
    var pageItems = items;
    if (state.flip && items.length) {
      app.appendChild(flipClock(items[0], "div"));
      pageItems = items.slice(1);
    }
    if (pageItems.length) {
      var pages = h("div", "pages n" + pageItems.length);
      pageItems.forEach(function (it) { pages.appendChild(calendarPage(it, "div")); });
      app.appendChild(pages);
    }
    var foot = h("div", "foot");
    app.appendChild(foot);
    if (items.length) {
      var toggle = h("button", "", t(state.flip ? "useCalendar" : "useFlip"));
      toggle.type = "button";
      toggle.addEventListener("click", function () { state.flip = !state.flip; render(); app.querySelector(".foot button").focus({ preventScroll: true }); });
      foot.appendChild(toggle);
    }
    var url = state.data.dashboard_url;
    if (url) {
      var a = h("a", "", t("openFull", { n: card.total }));
      a.href = url; a.target = "_blank"; a.rel = "noopener";
      a.addEventListener("click", function (e) { openLink(e, url); });
      foot.appendChild(a);
    }
    reportSize();
  }

  function openLink(e, url) {
    if (!hasHost) return;
    e.preventDefault();
    request("ui/open-link", { url: url }, 5000).catch(function () { window.open(url, "_blank", "noopener"); });
  }

  watchDays(function () {
    var card = state.data && state.data.card;
    return card ? card.others.concat(card.pinned || []) : [];
  }, render);

  // ---------- Theme: the host's choice, else the system's ----------
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  var hostTheme = null;
  function applyTheme() {
    var dark = hostTheme ? hostTheme === "dark" : !!(media && media.matches);
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  }
  if (media && media.addEventListener) media.addEventListener("change", applyTheme);
  applyTheme();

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
  setLocale(typeof navigator !== "undefined" ? navigator.language : "");
  render();
  if (hasHost) {
    request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo: { name: "day-count-mcp", version: "__APP_VERSION__" },
      appCapabilities: {}
    }, 10000).then(function (res) {
      var hc = res && res.hostContext;
      state.toolName = hc && hc.toolInfo && hc.toolInfo.tool && hc.toolInfo.tool.name;
      if (hc && hc.theme) { hostTheme = hc.theme; applyTheme(); }
      if (hc && hc.locale) { setLocale(hc.locale); render(); }
      notify("ui/notifications/initialized", {});
    }).catch(function () {
      notify("ui/notifications/initialized", {});
    }).then(function () {
      // Load the overview once if the host never pushes a tool-result, but not in place of a
      // create/update/delete card whose result is still on its way (e.g. waiting for approval)
      if (state.toolName && state.toolName !== "list_day_counts") return;
      setTimeout(function () { if (!state.data && !state.error && !state.awaitingResult) refresh().catch(function (err) { showError(err.message); }); }, 1500);
    });
  }
})();
</script>
</body>
</html>
`;

// Function replacers: the inserted text must not be scanned for replacement patterns
export const APP_HTML: string = TEMPLATE.replace("/*__SHARED_CSS__*/", () => SHARED_CSS)
  .replace("/*__SHARED_JS__*/", () => SHARED_JS)
  .replace("__APP_VERSION__", pkg.version);
