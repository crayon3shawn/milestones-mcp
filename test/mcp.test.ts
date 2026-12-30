/**
 * End-to-end: Worker fetch handler -> auth -> MCP JSON-RPC -> D1.
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, type TestD1 } from "./helpers/d1.ts";
import { handleRequest, type Env } from "../src/index.ts";
import { sha256Hex, constantTimeEqual, extractApiKey } from "../src/auth.ts";
import { UI_URI, UI_MIME } from "../src/server.ts";

const ALICE_KEY = "msk_alice_test_key";
const BOB_KEY = "msk_bob_test_key";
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
      assert.deepEqual(await res.json(), { ok: true, name: "milestones-mcp", version: "0.1.0", mcp: "/mcp" });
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
    const r = await call("create_milestone", { title: "Solo", target_date: "2027-01-01" }, SECRET_KEY);
    assert.equal(r.isError, undefined);
    const row = t.raw.prepare("SELECT user_id FROM milestones").get() as { user_id: string };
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
  test("tools/list has exactly 4 tools and list_milestones carries ui metadata", async () => {
    const res = await rpc("tools/list", {});
    const body = (await res.json()) as any;
    const tools = body.result.tools as any[];
    const names = tools.map((x) => x.name).sort();
    assert.deepEqual(names, ["create_milestone", "delete_milestone", "list_milestones", "update_milestone"]);
    const list = tools.find((x) => x.name === "list_milestones");
    assert.equal(list._meta.ui.resourceUri, UI_URI);
    assert.equal(list._meta["ui/resourceUri"], UI_URI);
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
    assert.match(c.text, /All D-Days/);
    assert.doesNotMatch(c.text, /<script[^>]+src=|<link[^>]+href=|https?:\/\/(?!www\.w3)/);
  });

  test("UI inline script parses", async () => {
    const res = await rpc("resources/read", { uri: UI_URI });
    const html = ((await res.json()) as any).result.contents[0].text as string;
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    assert.doesNotThrow(() => new Function(script));
  });

  test("repeat: yearly is stored, returned, and can be switched off", async () => {
    const r = await call("create_milestone", { title: "Birthday", target_date: "1990-05-01", repeat: "yearly" });
    const m = r.structuredContent.milestone;
    assert.equal(m.repeat, "yearly");
    assert.notEqual(m.status.phase, "milestone");
    assert.ok(m.status.anniversary > 30);
    const u = await call("update_milestone", { id: m.id, repeat: "none" });
    assert.equal(u.structuredContent.milestone.repeat, "none");
    assert.equal(u.structuredContent.milestone.status.phase, "milestone");
    const bad = await call("create_milestone", { title: "X", target_date: "2027-01-01", repeat: "weekly" });
    assert.equal(bad.isError, true);
    await call("delete_milestone", { id: m.id });
  });

  test("full flow: create, list, pin, filter, clear, archive, delete", async () => {
    const created = await call("create_milestone", {
      title: "Driving test",
      target_date: "2099-08-08",
      note: "First attempt",
      category: "License",
      pinned: true,
    });
    assert.equal(created.isError, undefined);
    const m = created.structuredContent.milestone;
    assert.equal(m.mode, undefined);
    assert.equal(m.steps, undefined);
    assert.equal(m.progress, undefined);
    assert.equal(m.timezone, "Australia/Brisbane");
    assert.equal(m.pinned, true);
    assert.equal(m.status.phase, "countdown");
    assert.match(m.status.dday_label, /^D-\d+$/);
    assert.ok(m.status.day_delta > 0);

    const past = await call("create_milestone", { title: "Moved to Australia", target_date: "2025-06-22", category: "Life" });
    const pastId = past.structuredContent.milestone.id;
    assert.equal(past.structuredContent.milestone.status.phase, "milestone");
    assert.match(past.structuredContent.milestone.status.dday_label, /^D\+\d+$/);
    assert.ok(past.structuredContent.milestone.status.day_delta < 0);

    let list = await call("list_milestones");
    let sc = list.structuredContent;
    assert.equal(sc.count, 2);
    assert.equal(sc.pinned_id, m.id);
    assert.deepEqual(sc.categories, ["License", "Life"]);
    const first = sc.milestones[0];
    assert.equal(first.id, m.id);
    assert.equal(first.status.date_text, "Sat, Aug 8, 2099");
    assert.match(first.status.summary, /^D-\d+ · \d+ days to go$/);
    const second = sc.milestones[1];
    assert.match(second.status.summary, /^D\+\d+ · .+ ago$/);
    assert.match(list.content[0]!.text, /^2 items:/);
    assert.match(list.content[0]!.text, /Driving test/);

    // pinning another item unpins the first
    await call("update_milestone", { id: pastId, pinned: true });
    list = await call("list_milestones");
    sc = list.structuredContent;
    assert.equal(sc.pinned_id, pastId);
    assert.equal(sc.milestones.filter((x: any) => x.pinned).length, 1);

    // category filter
    const filtered = await call("list_milestones", { category: "License" });
    assert.deepEqual(filtered.structuredContent.milestones.map((x: any) => x.id), [m.id]);

    // clearing fields
    const cleared = await call("update_milestone", { id: m.id, note: null, category: "", target_time: "" });
    assert.equal(cleared.structuredContent.milestone.note, null);
    assert.equal(cleared.structuredContent.milestone.category, null);
    assert.match(cleared.content[0]!.text, /^Updated: /);

    // moving the date into the past turns it into a milestone
    const moved = await call("update_milestone", { id: m.id, target_date: "2020-01-01" });
    assert.equal(moved.structuredContent.milestone.status.phase, "milestone");

    // archive
    await call("update_milestone", { id: m.id, archived: true });
    assert.equal((await call("list_milestones")).structuredContent.count, 1);
    assert.equal((await call("list_milestones", { include_archived: true })).structuredContent.count, 2);

    // delete
    const del = await call("delete_milestone", { id: m.id });
    assert.equal(del.isError, undefined);
    assert.match(del.content[0]!.text, /^Deleted: #/);
    assert.equal((await call("list_milestones", { include_archived: true })).structuredContent.count, 1);
  });

  test("mode is no longer part of the tool input schemas", async () => {
    const body = (await (await rpc("tools/list", {})).json()) as any;
    for (const name of ["create_milestone", "update_milestone"]) {
      const tool = body.result.tools.find((x: any) => x.name === name);
      assert.equal(tool.inputSchema.properties.mode, undefined, name);
    }
  });

  test("list_milestones description and schema document pinned_only", async () => {
    const body = (await (await rpc("tools/list", {})).json()) as any;
    const list = body.result.tools.find((x: any) => x.name === "list_milestones");
    assert.match(list.description, /pinned_only: true/);
    assert.match(list.description, /D-N/);
    assert.match(list.description, /D\+N/);
    assert.match(list.description, /compact/);
    assert.equal(list.inputSchema.properties.pinned_only.type, "boolean");
    assert.ok(!(list.inputSchema.required ?? []).includes("pinned_only"));
  });

  test("pinned_only: true (with a pin) returns only the pinned item", async () => {
    await call("create_milestone", { title: "Moved to Australia", target_date: "2025-06-22", category: "Life" });
    const pinned = await call("create_milestone", { title: "Driving test", target_date: "2099-08-08", category: "License", pinned: true });
    const pinnedId = pinned.structuredContent.milestone.id;
    await call("create_milestone", { title: "Other", target_date: "2099-01-01" });

    const r = await call("list_milestones", { pinned_only: true });
    assert.equal(r.isError, undefined);
    const sc = r.structuredContent;
    assert.equal(sc.pinned_only, true);
    assert.equal(sc.count, 1);
    assert.equal(sc.total_count, 3);
    assert.equal(sc.pinned_id, pinnedId);
    assert.deepEqual(sc.milestones.map((x: any) => x.id), [pinnedId]);
    assert.match(r.content[0]!.text, /Pinned item/);
    assert.match(r.content[0]!.text, /Driving test/);
    assert.doesNotMatch(r.content[0]!.text, /Moved to Australia|Other/);

    // pinned_only ignores the category filter
    const other = await call("list_milestones", { pinned_only: true, category: "Life" });
    assert.deepEqual(other.structuredContent.milestones.map((x: any) => x.id), [pinnedId]);

    // default (pinned_only: false) still returns the full list without pinned_only
    for (const args of [{}, { pinned_only: false }]) {
      const full = await call("list_milestones", args);
      assert.equal(full.structuredContent.count, 3);
      assert.equal(full.structuredContent.pinned_only, undefined);
    }
  });

  test("pinned_only: true (no pin) returns a friendly hint, no list", async () => {
    const empty = await call("list_milestones", { pinned_only: true });
    assert.equal(empty.isError, undefined);
    assert.equal(empty.structuredContent.pinned_only, true);
    assert.deepEqual(empty.structuredContent.milestones, []);
    assert.match(empty.content[0]!.text, /No item is pinned yet/);

    await call("create_milestone", { title: "Alpha", target_date: "2099-01-01" });
    const p = await call("create_milestone", { title: "Beta", target_date: "2099-02-01", pinned: true });
    await call("update_milestone", { id: p.structuredContent.milestone.id, pinned: false });

    const r = await call("list_milestones", { pinned_only: true });
    const sc = r.structuredContent;
    assert.equal(sc.pinned_only, true);
    assert.equal(sc.count, 0);
    assert.equal(sc.total_count, 2);
    assert.equal(sc.pinned_id, null);
    assert.deepEqual(sc.milestones, []);
    assert.match(r.content[0]!.text, /No item is pinned yet \(2 items in total\)/);
    assert.doesNotMatch(r.content[0]!.text, /Alpha|Beta/);

    // other users' pins never show up
    await call("create_milestone", { title: "bob's", target_date: "2099-01-01", pinned: true }, BOB_KEY);
    assert.deepEqual((await call("list_milestones", { pinned_only: true })).structuredContent.milestones, []);
  });

  test("wrong pinned_only type returns isError", async () => {
    const r = await call("list_milestones", { pinned_only: "yes" });
    assert.equal(r.isError, true);
    assert.match(r.content[0]!.text, /pinned_only must be true or false/);
  });

  test("UI is the slim card: pinned + next up + Open full view, no write actions", async () => {
    const res = await rpc("resources/read", { uri: UI_URI });
    const html = ((await res.json()) as any).result.contents[0].text as string;
    assert.match(html, /pinned_only/);
    assert.match(html, /Next up/);
    assert.match(html, /Open full view/);
    assert.match(html, /backdrop-filter/);
    assert.doesNotMatch(html, /create_milestone|update_milestone|delete_milestone|<form|renderFilters/);
  });

  test("list_milestones carries the card summary and the dashboard URL", async () => {
    await call("create_milestone", { title: "Pinned", target_date: "2099-01-01", pinned: true });
    for (const d of ["2098-01-01", "2098-02-01", "2098-03-01", "2098-04-01", "2000-01-01"]) {
      await call("create_milestone", { title: d, target_date: d });
    }
    for (const args of [{}, { pinned_only: true }]) {
      const sc = (await call("list_milestones", args)).structuredContent;
      assert.equal(sc.dashboard_url, "https://example.test/dashboard");
      assert.equal(sc.card.pinned.title, "Pinned");
      assert.deepEqual(sc.card.next.map((m: any) => m.title), ["2098-01-01", "2098-02-01", "2098-03-01"]);
      assert.equal(sc.card.upcoming_count, 5);
      assert.equal(sc.card.past_count, 1);
    }
  });

  test("other users' items return isError (not found)", async () => {
    const created = await call("create_milestone", { title: "alice's", target_date: "2099-01-01" });
    const id = created.structuredContent.milestone.id;

    for (const [name, args] of [
      ["update_milestone", { id, title: "hack" }],
      ["delete_milestone", { id }],
    ] as const) {
      const r = await call(name, args, BOB_KEY);
      assert.equal(r.isError, true, name);
      assert.match(r.content[0]!.text, /not found/);
    }
    assert.equal((await call("list_milestones", {}, BOB_KEY)).structuredContent.count, 0);
  });

  test("validation errors return isError with a clear message", async () => {
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["create_milestone", { title: "x", target_date: "2027-02-30" }, /YYYY-MM-DD/],
      ["create_milestone", { title: "x", target_date: "2027/08/08" }, /YYYY-MM-DD/],
      ["create_milestone", { title: "   ", target_date: "2027-08-08" }, /title must not be blank/],
      ["create_milestone", { title: "x", target_date: "2027-08-08", target_time: "25:00" }, /HH:MM/],
      ["create_milestone", { title: "x", target_date: "2027-08-08", timezone: "Mars/Base" }, /IANA/],
      ["update_milestone", { id: -1 }, /id must be a positive integer/],
      ["update_milestone", { id: 1, pinned: true, archived: true }, /cannot be pinned and archived at the same time/],
      ["update_milestone", { id: "abc" }, /id must be a positive integer/],
      ["delete_milestone", { id: 0 }, /id must be a positive integer/],
    ];
    for (const [name, args, re] of cases) {
      const r = await call(name, args);
      assert.equal(r.isError, true, `${name} ${JSON.stringify(args)}`);
      assert.match(r.content[0]!.text, re, `${name} ${JSON.stringify(args)} → ${r.content[0]!.text}`);
    }
  });

  test("custom time zone", async () => {
    const r = await call("create_milestone", { title: "Taipei", target_date: "2099-01-01", timezone: "Asia/Taipei" });
    assert.equal(r.structuredContent.milestone.timezone, "Asia/Taipei");
    assert.equal(r.structuredContent.milestone.status.target_iso, "2098-12-31T16:00:00.000Z");
  });
});
