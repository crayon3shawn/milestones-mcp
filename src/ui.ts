/**
 * ui://day-count/app.html: the MCP Apps card. It shows an overview,
 * the items the user asked for, or the item a tool has just changed, all as calendar pages,
 * plus a link to GET /dashboard. The first item can be switched to a flip clock (button or card_style).
 * The edit button changes an item's title, date, note and pinned state through update_day_count.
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
  button.page, button.flip { cursor: pointer; }
  button.page { font: inherit; }
  .form { display: grid; gap: 12px; }
  .form .field { display: grid; gap: 4px; font-weight: 600; }
  .form .field > input, .form .field > textarea { width: 100%; min-width: 0; padding: 9px 12px; font: 16px/1.4 var(--font); color: var(--text); background: var(--surface); border: 1px solid var(--muted); border-radius: 10px; }
  .form textarea { resize: vertical; }
  .form .check { display: flex; align-items: center; gap: 8px; font-weight: 600; }
  .form .check input { width: 20px; height: 20px; margin: 0; accent-color: var(--countdown); }
  .form .error { padding: 0; text-align: left; overflow-wrap: anywhere; }
  .foot > .primary { background: var(--countdown); border-color: var(--countdown); color: #ffffff; }
  .foot > :disabled { opacity: 0.55; cursor: default; }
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
      state.form = null;
      state.picking = false;
      state.saved = "";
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
    if (state.form) {
      app.className = "";
      app.appendChild(state.form);
      reportSize();
      return;
    }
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
    var badge = state.picking ? t("pickOne") : state.saved || (card.change ? t(card.change) : "");
    if (badge) {
      var status = h("div", "change", badge);
      status.setAttribute("role", "status");
      app.appendChild(status);
    }
    if (!card.pinned && !card.others.length) app.appendChild(h("div", "empty", t(card.total ? "noMatch" : "emptyAll")));
    var items = cardItems();
    // While picking, every item is a button that opens its form
    function show(draw, it) {
      if (!state.picking) return draw(it, "div");
      var el = draw(it, "button");
      el.type = "button";
      el.addEventListener("click", function () { openForm(it); });
      return el;
    }
    var pageItems = items;
    if (state.flip && items.length) {
      app.appendChild(show(flipClock, items[0]));
      pageItems = items.slice(1);
    }
    if (pageItems.length) {
      var pages = h("div", "pages n" + pageItems.length);
      pageItems.forEach(function (it) { pages.appendChild(show(calendarPage, it)); });
      app.appendChild(pages);
    }
    var foot = h("div", "foot");
    app.appendChild(foot);
    if (state.picking) {
      foot.appendChild(button("cancel", function () { state.picking = false; render(); focusOn(".edit"); }));
      reportSize();
      return;
    }
    if (items.length) {
      foot.appendChild(button(state.flip ? "useCalendar" : "useFlip", function () { state.flip = !state.flip; render(); focusOn(".foot button"); }));
    }
    if (items.length && card.change !== "deleted") {
      foot.appendChild(button("edit", function () {
        if (items.length === 1) { openForm(items[0]); return; }
        state.picking = true;
        render();
        focusOn("button");
      }, "edit"));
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

  function cardItems() {
    var card = state.data && state.data.card;
    return card ? (card.pinned ? [card.pinned] : []).concat(card.others) : [];
  }
  function focusOn(selector) {
    var el = app.querySelector(selector);
    if (el) el.focus({ preventScroll: true });
  }
  function button(key, onClick, cls) {
    var b = h("button", cls, t(key));
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  // ---------- Editing ----------
  // Plain elements, no form tag: the sandbox has no allow-forms, and hosts only let a write through after a click
  function openForm(item) {
    var form = h("div", "form");
    function field(key, tag, value, attrs) {
      var label = h("label", "field", t(key));
      var input = h(tag);
      Object.keys(attrs).forEach(function (k) { input.setAttribute(k, attrs[k]); });
      input.value = value;
      label.appendChild(input);
      form.appendChild(label);
      return input;
    }
    var title = field("fieldTitle", "input", item.title, { type: "text", maxlength: 200 });
    var date = field("fieldDate", "input", item.date, { type: "date", max: "9999-12-31" });
    var note = field("fieldNote", "textarea", item.note || "", { rows: 3, maxlength: 1000 });
    var pinned = null;
    if (!item.archived) {
      var check = h("label", "check");
      pinned = h("input");
      pinned.type = "checkbox";
      pinned.checked = item.pinned;
      check.appendChild(pinned);
      check.appendChild(h("span", "", t("fieldPinned")));
      form.appendChild(check);
    }
    var error = h("div", "error");
    error.setAttribute("role", "alert");
    error.hidden = true;
    form.appendChild(error);
    function fail(message) { error.textContent = message; error.hidden = false; reportSize(); }

    var cancel = button("cancel", function () { closeForm(""); });
    var save = button("save", function () {
      error.hidden = true;
      if (!title.value.trim()) { fail(t("needTitle")); title.focus(); return; }
      if (!date.value) { fail(t("needDate")); date.focus(); return; }
      // Only what the user changed, so an old card cannot overwrite newer values in other fields
      var args = { id: item.id };
      if (title.value.trim() !== item.title) args.title = title.value.trim();
      if (date.value !== item.date) args.date = date.value;
      if (note.value.trim() !== (item.note || "")) args.note = note.value.trim();
      if (pinned && pinned.checked !== item.pinned) args.pinned = pinned.checked;
      if (Object.keys(args).length === 1) { closeForm(""); return; }
      save.disabled = cancel.disabled = true;
      save.textContent = t("saving");
      callTool("update_day_count", args).then(function (res) {
        var view = res && res.structuredContent && res.structuredContent.day_count;
        if (!view) throw new Error(t("genericError"));
        applyUpdate(view);
        if (state.canUpdateContext) request("ui/update-model-context", { content: [{ type: "text", text: "The user edited an item on the card. " + resultText(res) }] }).catch(function () {});
        closeForm(t("updated") + (cardItems().length > 1 ? " · " + view.title : ""));
      }).catch(function (err) {
        save.disabled = cancel.disabled = false;
        save.textContent = t("save");
        fail(t("saveFailed", { m: err.message }));
      });
    }, "primary");
    var foot = h("div", "foot");
    foot.appendChild(cancel);
    foot.appendChild(save);
    form.appendChild(foot);
    state.form = form;
    render();
    title.focus({ preventScroll: true });
  }
  function closeForm(saved) {
    state.form = null;
    state.picking = false;
    if (saved) state.saved = saved;
    render();
    focusOn(".edit");
  }
  // Same order as sortDayCounts in src/server.ts
  function applyUpdate(view) {
    var now = Date.now();
    var items = cardItems().map(function (it) {
      if (it.id === view.id) return view;
      if (view.pinned) it.pinned = false;
      return it;
    });
    function group(it) { return it.archived ? 3 : it.pinned ? 0 : liveStatus(it, now).phase === "day_n" ? 2 : 1; }
    items.sort(function (a, b) { return group(a) - group(b) || liveStatus(a, now).count - liveStatus(b, now).count || a.id - b.id; });
    var card = state.data.card;
    card.pinned = items.filter(function (it) { return it.pinned; })[0] || null;
    card.others = items.filter(function (it) { return it !== card.pinned; });
  }

  function openLink(e, url) {
    if (!hasHost) return;
    e.preventDefault();
    request("ui/open-link", { url: url }, 5000).catch(function () { window.open(url, "_blank", "noopener"); });
  }

  // Re-rendering would take the focus away from an open form
  watchDays(cardItems, function () { if (!state.form) render(); });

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
    // The body, not the document: the document is never shorter than the frame, so it could not shrink back
    var height = Math.ceil(document.body.getBoundingClientRect().height);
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
      state.canUpdateContext = !!(res && res.hostCapabilities && res.hostCapabilities.updateModelContext);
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
