/**
 * End-to-end: Worker fetch handler -> auth -> MCP JSON-RPC -> D1.
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, type TestD1 } from "./helpers/d1.ts";
import { handleRequest, type Env } from "../src/index.ts";
import { sha256Hex, constantTimeEqual, extractApiKey } from "../src/auth.ts";
import { UI_URI, UI_MIME } from "../src/server.ts";

const ALICE_KEY = "dck_alice_test_key";
const BOB_KEY = "dck_bob_test_key";
const SECRET_KEY = "single-user-secret";

let t: TestD1;
let env: Env;

beforeEach(async () => {
  t = createTestDb();
  for (const [user, key] of [["alice", ALICE_KEY], ["bob", BOB_KEY]] as const) {
    t.raw.prepare("INSERT INTO api_keys (user_id, key_hash, label) VALUES (?, ?, 'test')").run(user, await sha256Hex(key));
  }
  env = { DB: t.asD1(), DEFAULT_TIMEZONE: "Australia/Brisbane", SINGLE_USER_ID: "owner" };
});

let rpcId = 1;
async function rpc(method: string, params: Record<string, unknown>, key: string | null = ALICE_KEY, viaHeader = false) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (key) {
    if (viaHeader) headers["x-api-key"] = key;
    else headers.authorization = `Bearer ${key}`;
  }
  const res = await handleRequest(
    new Request("https://example.test/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
    }),
    env,
  );
  return res;
}

async function call(name: string, args: Record<string, unknown> = {}, key: string = ALICE_KEY) {
  const res = await rpc("tools/call", { name, arguments: args }, key);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { result: any; error?: any };
  assert.equal(body.error, undefined, JSON.stringify(body.error));
  return body.result as {
    isError?: boolean;
    content: { type: string; text: string }[];
    structuredContent?: any;
  };
}

describe("HTTP routing & CORS", () => {
  test("/health and /", async () => {
    for (const path of ["/health", "/"]) {
      const res = await handleRequest(new Request("https://example.test" + path), env);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      assert.deepEqual(await res.json(), { ok: true, name: "day-count-mcp", version: "0.2.0", mcp: "/mcp" });
    }
  });

  test("other paths 404, OPTIONS 204", async () => {
    assert.equal((await handleRequest(new Request("https://example.test/nope"), env)).status, 404);
    const opt = await handleRequest(new Request("https://example.test/mcp", { method: "OPTIONS" }), env);
    assert.equal(opt.status, 204);
    assert.match(opt.headers.get("access-control-allow-headers")!, /x-api-key/);
  });
});

describe("auth", () => {
  test("missing or wrong key returns 401", async () => {
    assert.equal((await rpc("tools/list", {}, null)).status, 401);
    assert.equal((await rpc("tools/list", {}, "wrong")).status, 401);
  });

  test("Bearer and x-api-key both work and update last_used_at", async () => {
    assert.equal((await rpc("tools/list", {}, ALICE_KEY)).status, 200);
    assert.equal((await rpc("tools/list", {}, BOB_KEY, true)).status, 200);
    const row = t.raw.prepare("SELECT last_used_at FROM api_keys WHERE user_id = 'alice'").get() as { last_used_at: string };
    assert.ok(row.last_used_at);
  });

  test("revoked keys are rejected", async () => {
    t.raw.prepare("UPDATE api_keys SET revoked_at = 'now' WHERE user_id = 'alice'").run();
    assert.equal((await rpc("tools/list", {}, ALICE_KEY)).status, 401);
  });

  test("API_KEY secret fallback maps to SINGLE_USER_ID and creates the user", async () => {
    env.API_KEY = SECRET_KEY;
    const r = await call("create_day_count", { title: "Solo", date: "2027-01-01" }, SECRET_KEY);
    assert.equal(r.isError, undefined);
    const row = t.raw.prepare("SELECT user_id FROM day_counts").get() as { user_id: string };
    assert.equal(row.user_id, "owner");
  });

  test("helpers", async () => {
    assert.equal(constantTimeEqual("abc", "abc"), true);
    assert.equal(constantTimeEqual("abc", "abd"), false);
    assert.equal(constantTimeEqual("abc", "abcd"), false);
    assert.equal((await sha256Hex("abc")).length, 64);
    assert.equal(extractApiKey(new Request("https://x", { headers: { authorization: "bearer  k1 " } })), "k1");
    assert.equal(extractApiKey(new Request("https://x", { headers: { "x-api-key": "k2" } })), "k2");
    assert.equal(extractApiKey(new Request("https://x")), null);
  });
});

describe("MCP tools & UI resource", () => {
  test("tools/list has exactly 4 tools, all with the card attached", async () => {
    const res = await rpc("tools/list", {});
    const body = (await res.json()) as any;
    const tools = body.result.tools as any[];
    const names = tools.map((x) => x.name).sort();
    assert.deepEqual(names, ["create_day_count", "delete_day_count", "list_day_counts", "update_day_count"]);
    for (const tool of tools) {
      assert.equal(tool._meta.ui.resourceUri, UI_URI, tool.name);
      assert.equal(tool._meta["ui/resourceUri"], UI_URI, tool.name);
      // the card itself lists and edits; creating and deleting stay with the assistant
      assert.equal(tool._meta.ui.visibility.includes("app"), ["list_day_counts", "update_day_count"].includes(tool.name), tool.name);
    }
  });

  test("resources/read returns the self-contained MCP App HTML", async () => {
    const res = await rpc("resources/read", { uri: UI_URI });
    const body = (await res.json()) as any;
    const c = body.result.contents[0];
    assert.equal(c.uri, UI_URI);
    assert.equal(c.mimeType, UI_MIME);
    assert.equal(c._meta.ui.prefersBorder, true);
    assert.deepEqual(c._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
    assert.match(c.text, /^<!DOCTYPE html>/);
    assert.match(c.text, /ui\/initialize/);
    assert.match(c.text, /ui\/notifications\/size-changed/);
    assert.match(c.text, /Day Count/);
    assert.doesNotMatch(c.text, /<script[^>]+src=|<link[^>]+href=|https?:\/\/(?!www\.w3)/);
  });

  test("UI inline script parses", async () => {
    const res = await rpc("resources/read", { uri: UI_URI });
    const html = ((await res.json()) as any).result.contents[0].text as string;
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    assert.doesNotThrow(() => new Function(script));
  });

  test("full flow: create, list, pin, filter, clear, archive, delete", async () => {
    const created = await call("create_day_count", {
      title: "Driving test",
      date: "2099-08-08",
      note: "First attempt",
      category: "License",
      pinned: true,
    });
    assert.equal(created.isError, undefined);
    const m = created.structuredContent.day_count;
    assert.equal(m.timezone, "Australia/Brisbane");
    assert.equal(m.pinned, true);
    assert.equal(m.status.phase, "countdown");
    assert.match(m.status.label, /^\d+ days left$/);

    const past = await call("create_day_count", { title: "Moved to Australia", date: "2025-06-22", category: "Life" });
    const pastId = past.structuredContent.day_count.id;
    assert.equal(past.structuredContent.day_count.status.phase, "day_n");
    assert.match(past.structuredContent.day_count.status.label, /^Day \d+$/);

    let list = await call("list_day_counts");
    let sc = list.structuredContent;
    assert.equal(sc.count, 2);
    assert.equal(sc.pinned_id, m.id);
    assert.deepEqual(sc.categories, ["License", "Life"]);
    const first = sc.day_counts[0];
    assert.equal(first.id, m.id);
    assert.equal(first.status.date_text, "Sat, Aug 8, 2099");
    assert.match(list.content[0]!.text, /Moved to Australia \| Sun, Jun 22, 2025 \| Day \d+/);
    assert.match(list.content[0]!.text, /^2 items:/);
    assert.match(list.content[0]!.text, /Driving test/);

    // pinning another item unpins the first
    await call("update_day_count", { id: pastId, pinned: true });
    list = await call("list_day_counts");
    sc = list.structuredContent;
    assert.equal(sc.pinned_id, pastId);
    assert.equal(sc.day_counts.filter((x: any) => x.pinned).length, 1);

    // category filter
    const filtered = await call("list_day_counts", { category: "License" });
    assert.deepEqual(filtered.structuredContent.day_counts.map((x: any) => x.id), [m.id]);

    // clearing fields
    const cleared = await call("update_day_count", { id: m.id, note: null, category: "" });
    assert.equal(cleared.structuredContent.day_count.note, null);
    assert.equal(cleared.structuredContent.day_count.category, null);
    assert.match(cleared.content[0]!.text, /^Updated: /);

    // moving the date into the past turns it into Day N
    const moved = await call("update_day_count", { id: m.id, date: "2020-01-01" });
    assert.equal(moved.structuredContent.day_count.status.phase, "day_n");

    // archive
    await call("update_day_count", { id: m.id, archived: true });
    assert.equal((await call("list_day_counts")).structuredContent.count, 1);
    assert.equal((await call("list_day_counts", { include_archived: true })).structuredContent.count, 2);

    // delete
    const del = await call("delete_day_count", { id: m.id });
    assert.equal(del.isError, undefined);
    assert.match(del.content[0]!.text, /^Deleted: #/);
    assert.equal((await call("list_day_counts", { include_archived: true })).structuredContent.count, 1);
  });

  test("list_day_counts description and schema document pinned_only", async () => {
    const body = (await (await rpc("tools/list", {})).json()) as any;
    const list = body.result.tools.find((x: any) => x.name === "list_day_counts");
    assert.match(list.description, /pinned_only: true/);
    assert.match(list.description, /Day 1/);
    assert.match(list.description, /compact/);
    assert.equal(list.inputSchema.properties.pinned_only.type, "boolean");
    assert.ok(!(list.inputSchema.required ?? []).includes("pinned_only"));
  });

  test("pinned_only: true (with a pin) returns only the pinned item", async () => {
    await call("create_day_count", { title: "Moved to Australia", date: "2025-06-22", category: "Life" });
    const pinned = await call("create_day_count", { title: "Driving test", date: "2099-08-08", category: "License", pinned: true });
    const pinnedId = pinned.structuredContent.day_count.id;
    await call("create_day_count", { title: "Other", date: "2099-01-01" });

    const r = await call("list_day_counts", { pinned_only: true });
    assert.equal(r.isError, undefined);
    const sc = r.structuredContent;
    assert.equal(sc.pinned_only, true);
    assert.equal(sc.count, 1);
    assert.equal(sc.total_count, 3);
    assert.equal(sc.pinned_id, pinnedId);
    assert.deepEqual(sc.day_counts.map((x: any) => x.id), [pinnedId]);
    assert.match(r.content[0]!.text, /Pinned item/);
    assert.match(r.content[0]!.text, /Driving test/);
    assert.doesNotMatch(r.content[0]!.text, /Moved to Australia|Other/);

    // pinned_only ignores the category filter
    const other = await call("list_day_counts", { pinned_only: true, category: "Life" });
    assert.deepEqual(other.structuredContent.day_counts.map((x: any) => x.id), [pinnedId]);

    // default (pinned_only: false) still returns the full list without pinned_only
    for (const args of [{}, { pinned_only: false }]) {
      const full = await call("list_day_counts", args);
      assert.equal(full.structuredContent.count, 3);
      assert.equal(full.structuredContent.pinned_only, undefined);
    }
  });

  test("pinned_only: true (no pin) returns a friendly hint, no list", async () => {
    const empty = await call("list_day_counts", { pinned_only: true });
    assert.equal(empty.isError, undefined);
    assert.equal(empty.structuredContent.pinned_only, true);
    assert.deepEqual(empty.structuredContent.day_counts, []);
    assert.match(empty.content[0]!.text, /No item is pinned yet/);

    await call("create_day_count", { title: "Alpha", date: "2099-01-01" });
    const p = await call("create_day_count", { title: "Beta", date: "2099-02-01", pinned: true });
    await call("update_day_count", { id: p.structuredContent.day_count.id, pinned: false });

    const r = await call("list_day_counts", { pinned_only: true });
    const sc = r.structuredContent;
    assert.equal(sc.pinned_only, true);
    assert.equal(sc.count, 0);
    assert.equal(sc.total_count, 2);
    assert.equal(sc.pinned_id, null);
    assert.deepEqual(sc.day_counts, []);
    assert.match(r.content[0]!.text, /No item is pinned yet \(2 items in total\)/);
    assert.doesNotMatch(r.content[0]!.text, /Alpha|Beta/);

    // other users' pins never show up
    await call("create_day_count", { title: "bob's", date: "2099-01-01", pinned: true }, BOB_KEY);
    assert.deepEqual((await call("list_day_counts", { pinned_only: true })).structuredContent.day_counts, []);
  });

  test("wrong pinned_only type returns isError", async () => {
    const r = await call("list_day_counts", { pinned_only: "yes" });
    assert.equal(r.isError, true);
    assert.match(r.content[0]!.text, /pinned_only must be true or false/);
  });

  test("UI is the card: calendar pages, a flip clock option, editing and a dashboard link", async () => {
    const res = await rpc("resources/read", { uri: UI_URI });
    const html = ((await res.json()) as any).result.contents[0].text as string;
    assert.match(html, /if \(state\.flip && items\.length\)/);
    assert.match(html, /calendarPage\(it/);
    assert.match(html, /dashboard_url/);
    assert.match(html, /callTool\("update_day_count", args\)/);
    // the sandbox blocks form submission, and the card neither creates nor deletes
    assert.doesNotMatch(html, /create_day_count|delete_day_count|<form|renderFilters/);
  });

  test("list_day_counts carries the card summary and the dashboard URL", async () => {
    await call("create_day_count", { title: "Pinned", date: "2099-01-01", pinned: true });
    for (const d of ["2098-01-01", "2098-02-01", "2098-03-01", "2098-04-01", "2000-01-01"]) {
      await call("create_day_count", { title: d, date: d });
    }
    for (const [args, others] of [
      [{}, ["2098-01-01", "2098-02-01", "2098-03-01"]],
      [{ pinned_only: true }, []],
    ] as const) {
      const sc = (await call("list_day_counts", args)).structuredContent;
      assert.equal(sc.dashboard_url, "https://example.test/dashboard");
      assert.equal(sc.card_style, "calendar");
      assert.equal((await call("list_day_counts", { ...args, card_style: "flip" })).structuredContent.card_style, "flip");
      assert.equal(sc.card.change, null);
      assert.equal(sc.card.pinned.title, "Pinned");
      assert.deepEqual(sc.card.others.map((m: any) => m.title), others);
      assert.equal(sc.card.total, 6);
    }
  });

  test("the card shows only the items asked for by query, ids or category", async () => {
    const add = async (title: string, date: string, over = {}) =>
      (await call("create_day_count", { title, date, ...over })).structuredContent.day_count.id as number;
    const visa = await add("Visa expiry", "2098-01-01", { category: "Visa" });
    const trip = await add("Trip to Taiwan", "2098-02-01", { pinned: true });
    const lease = await add("Old lease", "2020-01-01");
    await call("update_day_count", { id: lease, archived: true });
    const bobs = (await call("create_day_count", { title: "bob's visa", date: "2098-01-01" }, BOB_KEY)).structuredContent.day_count.id;

    const shown = async (args: Record<string, unknown>) => {
      const r = await call("list_day_counts", args);
      const { card, day_counts } = r.structuredContent;
      const ids = [card.pinned, ...card.others].filter(Boolean).map((m: any) => m.id);
      assert.deepEqual(ids, day_counts.map((m: any) => m.id));
      assert.equal(card.total, 2);
      return { ids, text: r.content[0]!.text };
    };
    assert.deepEqual((await shown({ query: " VISA " })).ids, [visa]);
    assert.deepEqual((await shown({ category: "Visa" })).ids, [visa]);
    assert.deepEqual((await shown({ ids: [visa, trip] })).ids, [trip, visa]);
    assert.deepEqual((await shown({ ids: [lease] })).ids, [lease]);
    assert.deepEqual((await shown({ query: "lease" })).ids, []);
    const other = await shown({ ids: [visa, bobs] });
    assert.deepEqual(other.ids, [visa]);
    assert.match(other.text, new RegExp(`Not shown \\(no match\\): #${bobs}`));
    assert.match((await shown({ query: "nothing" })).text, /^No matching items\./);
    assert.equal((await call("list_day_counts", { ids: [] })).isError, true);
  });

  test("create, update and delete put just the changed item on the card", async () => {
    await call("create_day_count", { title: "Pinned", date: "2098-01-01", pinned: true });
    const created = (await call("create_day_count", { title: "New", date: "2098-02-01" })).structuredContent;
    const id = created.day_count.id;
    const check = (sc: any, change: string, total: number, title: string) => {
      assert.equal(sc.card.change, change);
      assert.equal(sc.card.pinned, null);
      assert.deepEqual(sc.card.others.map((m: any) => m.title), [title]);
      assert.equal(sc.card.total, total);
      assert.equal(sc.dashboard_url, "https://example.test/dashboard");
    };
    check(created, "created", 2, "New");
    check((await call("update_day_count", { id, title: "Renamed" })).structuredContent, "updated", 2, "Renamed");
    check((await call("delete_day_count", { id })).structuredContent, "deleted", 1, "Renamed");
  });

  test("other users' items return isError (not found)", async () => {
    const created = await call("create_day_count", { title: "alice's", date: "2099-01-01" });
    const id = created.structuredContent.day_count.id;

    for (const [name, args] of [
      ["update_day_count", { id, title: "hack" }],
      ["delete_day_count", { id }],
    ] as const) {
      const r = await call(name, args, BOB_KEY);
      assert.equal(r.isError, true, name);
      assert.match(r.content[0]!.text, /not found/);
    }
    assert.equal((await call("list_day_counts", {}, BOB_KEY)).structuredContent.count, 0);
  });

  test("validation errors return isError with a clear message", async () => {
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["create_day_count", { title: "x", date: "2027-02-30" }, /YYYY-MM-DD/],
      ["create_day_count", { title: "x", date: "2027/08/08" }, /YYYY-MM-DD/],
      ["create_day_count", { title: "   ", date: "2027-08-08" }, /title must not be blank/],
      ["create_day_count", { title: "x", date: "2027-08-08", timezone: "Mars/Base" }, /IANA/],
      ["update_day_count", { id: -1 }, /id must be a positive integer/],
      ["update_day_count", { id: 1, pinned: true, archived: true }, /cannot be pinned and archived at the same time/],
      ["update_day_count", { id: "abc" }, /id must be a positive integer/],
      ["delete_day_count", { id: 0 }, /id must be a positive integer/],
    ];
    for (const [name, args, re] of cases) {
      const r = await call(name, args);
      assert.equal(r.isError, true, `${name} ${JSON.stringify(args)}`);
      assert.match(r.content[0]!.text, re, `${name} ${JSON.stringify(args)} → ${r.content[0]!.text}`);
    }
  });

  test("custom time zone", async () => {
    const r = await call("create_day_count", { title: "Taipei", date: "2099-01-01", timezone: "Asia/Taipei" });
    assert.equal(r.structuredContent.day_count.timezone, "Asia/Taipei");
  });
});
