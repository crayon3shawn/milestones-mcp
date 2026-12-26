/**
 * 端對端：透過 Worker 的 fetch handler 走完驗證 → MCP JSON-RPC → D1。
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, type TestD1 } from "./helpers/d1.ts";
import { handleRequest, type Env } from "../src/index.ts";
import { sha256Hex, constantTimeEqual, extractApiKey } from "../src/auth.ts";
import { UI_URI, UI_MIME, SERVER_VERSION } from "../src/server.ts";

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

describe("HTTP 路由與 CORS", () => {
  test("/health 與 /", async () => {
    for (const path of ["/health", "/"]) {
      const res = await handleRequest(new Request(`https://example.test${path}`), env);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      assert.deepEqual(await res.json(), { ok: true, name: "milestones-mcp", version: SERVER_VERSION, mcp: "/mcp" });
    }
  });

  test("其他路徑 404、OPTIONS 204", async () => {
    assert.equal((await handleRequest(new Request("https://example.test/nope"), env)).status, 404);
    const opt = await handleRequest(new Request("https://example.test/mcp", { method: "OPTIONS" }), env);
    assert.equal(opt.status, 204);
    assert.match(opt.headers.get("access-control-allow-headers")!, /x-api-key/);
  });
});

describe("驗證", () => {
  test("沒有 key 或 key 錯誤回 401", async () => {
    assert.equal((await rpc("tools/list", {}, null)).status, 401);
    assert.equal((await rpc("tools/list", {}, "wrong")).status, 401);
  });

  test("Bearer 與 x-api-key 都可以，並更新 last_used_at", async () => {
    assert.equal((await rpc("tools/list", {}, ALICE_KEY)).status, 200);
    assert.equal((await rpc("tools/list", {}, BOB_KEY, true)).status, 200);
    const row = t.raw.prepare("SELECT last_used_at FROM api_keys WHERE user_id = 'alice'").get() as { last_used_at: string };
    assert.ok(row.last_used_at);
  });

  test("撤銷的 key 無法使用", async () => {
    t.raw.prepare("UPDATE api_keys SET revoked_at = 'now' WHERE user_id = 'alice'").run();
    assert.equal((await rpc("tools/list", {}, ALICE_KEY)).status, 401);
  });

  test("API_KEY secret fallback 對應 SINGLE_USER_ID，並自動建立使用者", async () => {
    env.API_KEY = SECRET_KEY;
    const r = await call("create_milestone", { title: "單人", target_date: "2027-01-01" }, SECRET_KEY);
    assert.equal(r.isError, undefined);
    const row = t.raw.prepare("SELECT user_id FROM milestones").get() as { user_id: string };
    assert.equal(row.user_id, "owner");
  });

  test("工具函式", async () => {
    assert.equal(constantTimeEqual("abc", "abc"), true);
    assert.equal(constantTimeEqual("abc", "abd"), false);
    assert.equal(constantTimeEqual("abc", "abcd"), false);
    assert.equal((await sha256Hex("abc")).length, 64);
    assert.equal(extractApiKey(new Request("https://x", { headers: { authorization: "bearer  k1 " } })), "k1");
    assert.equal(extractApiKey(new Request("https://x", { headers: { "x-api-key": "k2" } })), "k2");
    assert.equal(extractApiKey(new Request("https://x")), null);
  });
});

describe("MCP 工具與 UI 資源", () => {
  test("tools/list 含所有工具，list_milestones 帶 ui 中繼資料", async () => {
    const res = await rpc("tools/list", {});
    const body = (await res.json()) as any;
    const tools = body.result.tools as any[];
    const names = tools.map((x) => x.name).sort();
    assert.deepEqual(names, [
      "add_milestone_step",
      "create_milestone",
      "delete_milestone",
      "delete_milestone_step",
      "list_milestones",
      "toggle_milestone_step",
      "update_milestone",
    ]);
    const list = tools.find((x) => x.name === "list_milestones");
    assert.equal(list._meta.ui.resourceUri, UI_URI);
    assert.equal(list._meta["ui/resourceUri"], UI_URI);
  });

  test("resources/read 回傳自包含的 MCP App HTML", async () => {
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
    assert.match(c.text, /All items/);
    assert.doesNotMatch(c.text, /<script[^>]+src=|<link[^>]+href=|https?:\/\/(?!www\.w3)/);
  });

  test("UI 內嵌腳本語法正確", async () => {
    const res = await rpc("resources/read", { uri: UI_URI });
    const html = ((await res.json()) as any).result.contents[0].text as string;
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    assert.doesNotThrow(() => new Function(script));
  });

  test("UI 的 en 與 zh-TW 字典 key 完全一致", async () => {
    const res = await rpc("resources/read", { uri: UI_URI });
    const html = ((await res.json()) as any).result.contents[0].text as string;
    const literal = /var MESSAGES = (\{[\s\S]*?\n {2}\});/.exec(html)![1]!;
    const messages = new Function(`return ${literal};`)() as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.keys(messages).sort(), ["en", "zh-TW"]);
    assert.deepEqual(Object.keys(messages["zh-TW"]!).sort(), Object.keys(messages.en!).sort());
    assert.ok(!html.includes("簽證"), "不應再有個人化預設分類");
  });

  test("完整流程：新增、列出、釘選、步驟、封存、刪除", async () => {
    const created = await call("create_milestone", {
      title: "HR 駕照直考",
      target_date: "2099-08-08",
      note: "第一次考",
      category: "證照",
      pinned: true,
    });
    assert.equal(created.isError, undefined);
    const m = created.structuredContent.milestone;
    assert.equal(m.mode, "auto");
    assert.equal(m.timezone, "Australia/Brisbane");
    assert.equal(m.pinned, true);
    assert.equal(m.status.effective_mode, "countdown");

    const up = await call("create_milestone", {
      title: "來澳洲",
      target_date: "2025-06-22",
      mode: "countup",
      category: "生活",
    });
    const upId = up.structuredContent.milestone.id;

    const s1 = await call("add_milestone_step", { milestone_id: m.id, title: "預約考試" });
    await call("add_milestone_step", { milestone_id: m.id, title: "體檢", due_date: "2099-01-01" });
    await call("toggle_milestone_step", { step_id: s1.structuredContent.step.id });

    let list = await call("list_milestones");
    let sc = list.structuredContent;
    assert.equal(sc.count, 2);
    assert.equal(sc.pinned_id, m.id);
    assert.deepEqual(sc.categories, ["生活", "證照"]);
    const first = sc.milestones[0];
    assert.equal(first.id, m.id);
    assert.deepEqual(first.progress, { done: 1, total: 2, text: "1/2 done" });
    assert.equal(first.status.date_text, "Sat, Aug 8, 2099");
    const second = sc.milestones[1];
    assert.equal(second.status.effective_mode, "countup");
    assert.match(second.status.summary, / since$/);
    assert.match(list.content[0]!.text, /HR 駕照直考/);

    // 釘選另一個項目 → 原本的自動取消
    await call("update_milestone", { id: upId, pinned: true });
    list = await call("list_milestones");
    sc = list.structuredContent;
    assert.equal(sc.pinned_id, upId);
    assert.equal(sc.milestones.filter((x: any) => x.pinned).length, 1);

    // 分類篩選
    const filtered = await call("list_milestones", { category: "證照" });
    assert.deepEqual(filtered.structuredContent.milestones.map((x: any) => x.id), [m.id]);

    // 清除欄位
    const cleared = await call("update_milestone", { id: m.id, note: null, category: "", target_time: "" });
    assert.equal(cleared.structuredContent.milestone.note, null);
    assert.equal(cleared.structuredContent.milestone.category, null);

    // 封存
    await call("update_milestone", { id: m.id, archived: true });
    assert.equal((await call("list_milestones")).structuredContent.count, 1);
    assert.equal((await call("list_milestones", { include_archived: true })).structuredContent.count, 2);

    // 刪除步驟與項目
    const del = await call("delete_milestone_step", { step_id: s1.structuredContent.step.id });
    assert.equal(del.isError, undefined);
    await call("delete_milestone", { id: m.id });
    assert.equal((await call("list_milestones", { include_archived: true })).structuredContent.count, 1);
  });

  test("list_milestones 的 description 與 schema 說明 pinned_only", async () => {
    const body = (await (await rpc("tools/list", {})).json()) as any;
    const list = body.result.tools.find((x: any) => x.name === "list_milestones");
    assert.match(list.description, /pinned_only: true/);
    assert.match(list.description, /main countdown/);
    assert.equal(list.inputSchema.properties.pinned_only.type, "boolean");
    assert.ok(!(list.inputSchema.required ?? []).includes("pinned_only"));
  });

  test("pinned_only: true（有釘選）只回傳釘選項目", async () => {
    await call("create_milestone", { title: "來澳洲", target_date: "2025-06-22", mode: "countup", category: "生活" });
    const pinned = await call("create_milestone", { title: "HR 駕照直考", target_date: "2099-08-08", category: "證照", pinned: true });
    const pinnedId = pinned.structuredContent.milestone.id;
    await call("add_milestone_step", { milestone_id: pinnedId, title: "預約考試", done: true });
    await call("add_milestone_step", { milestone_id: pinnedId, title: "體檢" });
    await call("create_milestone", { title: "其他", target_date: "2099-01-01" });

    const r = await call("list_milestones", { pinned_only: true });
    assert.equal(r.isError, undefined);
    const sc = r.structuredContent;
    assert.equal(sc.pinned_only, true);
    assert.equal(sc.count, 1);
    assert.equal(sc.total_count, 3);
    assert.equal(sc.pinned_id, pinnedId);
    assert.deepEqual(sc.milestones.map((x: any) => x.id), [pinnedId]);
    assert.deepEqual(sc.milestones[0].progress, { done: 1, total: 2, text: "1/2 done" });
    assert.match(r.content[0]!.text, /Pinned item/);
    assert.match(r.content[0]!.text, /HR 駕照直考/);
    assert.doesNotMatch(r.content[0]!.text, /來澳洲|其他/);

    // pinned_only 忽略 category 篩選
    const other = await call("list_milestones", { pinned_only: true, category: "生活" });
    assert.deepEqual(other.structuredContent.milestones.map((x: any) => x.id), [pinnedId]);

    // 預設（pinned_only: false）仍回傳完整清單，且不帶 pinned_only
    for (const args of [{}, { pinned_only: false }]) {
      const full = await call("list_milestones", args);
      assert.equal(full.structuredContent.count, 3);
      assert.equal(full.structuredContent.pinned_only, undefined);
    }
  });

  test("pinned_only: true（無釘選）回傳友善提示，不列出清單", async () => {
    const empty = await call("list_milestones", { pinned_only: true });
    assert.equal(empty.isError, undefined);
    assert.equal(empty.structuredContent.pinned_only, true);
    assert.deepEqual(empty.structuredContent.milestones, []);
    assert.match(empty.content[0]!.text, /No item is pinned/);

    await call("create_milestone", { title: "甲", target_date: "2099-01-01" });
    const p = await call("create_milestone", { title: "乙", target_date: "2099-02-01", pinned: true });
    await call("update_milestone", { id: p.structuredContent.milestone.id, pinned: false });

    const r = await call("list_milestones", { pinned_only: true });
    const sc = r.structuredContent;
    assert.equal(sc.pinned_only, true);
    assert.equal(sc.count, 0);
    assert.equal(sc.total_count, 2);
    assert.equal(sc.pinned_id, null);
    assert.deepEqual(sc.milestones, []);
    assert.match(r.content[0]!.text, /No item is pinned \(2 items in total\)/);
    assert.doesNotMatch(r.content[0]!.text, /甲|乙/);

    // 其他使用者的釘選不會出現
    await call("create_milestone", { title: "bob 的", target_date: "2099-01-01", pinned: true }, BOB_KEY);
    assert.deepEqual((await call("list_milestones", { pinned_only: true })).structuredContent.milestones, []);
  });

  test("pinned_only 型別錯誤回 isError", async () => {
    const r = await call("list_milestones", { pinned_only: "yes" });
    assert.equal(r.isError, true);
    assert.match(r.content[0]!.text, /pinned_only must be true or false/);
  });

  test("UI 支援 pinned_only 精簡模式", async () => {
    const res = await rpc("resources/read", { uri: UI_URI });
    const html = ((await res.json()) as any).result.contents[0].text as string;
    assert.match(html, /pinned_only/);
    assert.match(html, /Expand all/);
    assert.match(html, /View all/);
    assert.match(html, /Nothing pinned yet/);
    assert.match(html, /展開全部/); // zh-TW 字典也在
    assert.doesNotMatch(html, /__APP_VERSION__/);
  });

  test("其他使用者的項目回 isError（找不到）", async () => {
    const created = await call("create_milestone", { title: "alice 的", target_date: "2099-01-01" });
    const id = created.structuredContent.milestone.id;
    const step = await call("add_milestone_step", { milestone_id: id, title: "s" });
    const stepId = step.structuredContent.step.id;

    for (const [name, args] of [
      ["update_milestone", { id, title: "hack" }],
      ["delete_milestone", { id }],
      ["add_milestone_step", { milestone_id: id, title: "x" }],
      ["toggle_milestone_step", { step_id: stepId }],
      ["delete_milestone_step", { step_id: stepId }],
    ] as const) {
      const r = await call(name, args, BOB_KEY);
      assert.equal(r.isError, true, name);
      assert.match(r.content[0]!.text, /not found/);
    }
    assert.equal((await call("list_milestones", {}, BOB_KEY)).structuredContent.count, 0);
  });

  test("輸入驗證錯誤回 isError 並附清楚訊息", async () => {
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["create_milestone", { title: "x", target_date: "2027-02-30" }, /YYYY-MM-DD/],
      ["create_milestone", { title: "x", target_date: "2027/08/08" }, /YYYY-MM-DD/],
      ["create_milestone", { title: "   ", target_date: "2027-08-08" }, /title must not be blank/],
      ["create_milestone", { title: "x", target_date: "2027-08-08", target_time: "25:00" }, /HH:MM/],
      ["create_milestone", { title: "x", target_date: "2027-08-08", mode: "forever" }, /countdown/],
      ["create_milestone", { title: "x", target_date: "2027-08-08", timezone: "Mars/Base" }, /IANA/],
      ["update_milestone", { id: -1 }, /id must be a positive integer/],
      ["update_milestone", { id: 1, pinned: true, archived: true }, /cannot be pinned and archived/],
      ["add_milestone_step", { milestone_id: 1, title: "" }, /title must not be blank/],
      ["toggle_milestone_step", { step_id: "abc" }, /step_id must be a positive integer/],
    ];
    for (const [name, args, re] of cases) {
      const r = await call(name, args);
      assert.equal(r.isError, true, `${name} ${JSON.stringify(args)}`);
      assert.match(r.content[0]!.text, re, `${name} ${JSON.stringify(args)} → ${r.content[0]!.text}`);
    }
  });

  test("自訂時區", async () => {
    const r = await call("create_milestone", { title: "台北", target_date: "2099-01-01", timezone: "Asia/Taipei" });
    assert.equal(r.structuredContent.milestone.timezone, "Asia/Taipei");
    assert.equal(r.structuredContent.milestone.status.target_iso, "2098-12-31T16:00:00.000Z");
  });
});
