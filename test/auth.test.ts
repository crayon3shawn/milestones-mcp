/**
 * 驗證細節、路由邊界與錯誤訊息不外洩。
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, type TestD1 } from "./helpers/d1.ts";
import { handleRequest, type Env } from "../src/index.ts";
import { authenticate, extractApiKey, sha256Hex, LAST_USED_THROTTLE_MS } from "../src/auth.ts";
import { errorResult, SERVER_VERSION } from "../src/server.ts";
import { NotFoundError, ValidationError } from "../src/db.ts";
import pkg from "../package.json" with { type: "json" };

const KEY = "msk_test_key";
let t: TestD1;
let env: Env;

beforeEach(async () => {
  t = createTestDb();
  t.raw.prepare("INSERT INTO api_keys (user_id, key_hash, label) VALUES ('alice', ?, 'test')").run(await sha256Hex(KEY));
  env = { DB: t.asD1() };
});

const req = (headers: Record<string, string> = {}, method = "POST", path = "/mcp") =>
  new Request(`https://example.test${path}`, { method, headers });

describe("authenticate", () => {
  test("超過 512 字元的 key 直接拒絕", async () => {
    assert.equal(await authenticate(req({ authorization: `Bearer ${"a".repeat(513)}` }), env), null);
  });

  test("Bearer 只有空白視為沒有 key", async () => {
    assert.equal(await authenticate(req({ authorization: "Bearer    " }), env), null);
  });

  test("last_used_at 有節流：短時間內不重複寫入", async () => {
    const first = await authenticate(req({ authorization: `Bearer ${KEY}` }), env);
    assert.deepEqual(first, { userId: "alice", via: "d1" });
    const read = () => (t.raw.prepare("SELECT last_used_at FROM api_keys").get() as { last_used_at: string }).last_used_at;
    const stamp = read();
    assert.ok(stamp);
    await authenticate(req({ authorization: `Bearer ${KEY}` }), env);
    assert.equal(read(), stamp);

    const old = new Date(Date.now() - LAST_USED_THROTTLE_MS - 1000).toISOString();
    t.raw.prepare("UPDATE api_keys SET last_used_at = ?").run(old);
    await authenticate(req({ authorization: `Bearer ${KEY}` }), env);
    assert.notEqual(read(), old);
  });

  test("沒有設定 API_KEY 時，任意 key 都不會走 secret fallback", async () => {
    assert.equal(await authenticate(req({ "x-api-key": "anything" }), env), null);
  });
});

describe("extractApiKey", () => {
  const get = (authorization: string) => extractApiKey(new Request("https://x", { headers: { authorization } }));
  test("接受 Bearer、重複 Bearer 與沒有 scheme 的 key", () => {
    assert.equal(get("Bearer k1"), "k1");
    assert.equal(get("bearer Bearer k2"), "k2");
    assert.equal(get("k3"), "k3");
  });
  test("其他 scheme 或空值不算 key", () => {
    assert.equal(get("Basic dXNlcjpwYXNz"), null);
    assert.equal(get("Bearer"), null);
  });
});

describe("路由邊界", () => {
  test("/mcp 不支援的方法回 405 並帶 Allow", async () => {
    const res = await handleRequest(req({}, "PUT"), env);
    assert.equal(res.status, 405);
    assert.match(res.headers.get("allow")!, /POST/);
  });

  test("401 帶 WWW-Authenticate 與 CORS", async () => {
    const res = await handleRequest(req(), env);
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate")!, /^Bearer/);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  });

  test("D1 故障時回 500 auth_unavailable，不洩漏細節", async () => {
    const broken = { prepare() { throw new Error("D1_ERROR: secret internals"); } } as unknown as D1Database;
    const orig = console.error;
    console.error = () => {};
    try {
      const res = await handleRequest(req({ authorization: `Bearer ${KEY}` }), { DB: broken });
      assert.equal(res.status, 500);
      assert.doesNotMatch(await res.text(), /secret internals/);
    } finally {
      console.error = orig;
    }
  });

  test("版本號來自 package.json", () => {
    assert.equal(SERVER_VERSION, pkg.version);
  });
});

const text = (r: ReturnType<typeof errorResult>) => (r.content[0] as { text: string }).text;

describe("errorResult", () => {
  test("已知錯誤原樣顯示", () => {
    assert.equal(text(errorResult(new NotFoundError("Milestone #1 not found"))), "Milestone #1 not found");
    assert.equal(text(errorResult(new ValidationError("bad input"))), "bad input");
  });

  test("未知錯誤不外洩內部訊息", () => {
    const orig = console.error;
    console.error = () => {};
    try {
      const r = errorResult(new Error("D1_ERROR: no such table: secret_table"));
      assert.equal(r.isError, true);
      assert.doesNotMatch(text(r), /secret_table|D1_ERROR/);
    } finally {
      console.error = orig;
    }
  });
});
