/**
 * Grok 整合：以假的 fetch 模擬 xAI Responses API，驗證工具轉換與 function calling 迴圈；
 * 工具實際透過 Worker 的 MCP 端點執行（node:sqlite 模擬 D1）。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/d1.ts";
import { handleRequest } from "../src/index.ts";
import { sha256Hex } from "../src/auth.ts";
import {
  buildRemoteMcpRequest,
  GrokApiError,
  responseText,
  runGrokAgent,
  toGrokTools,
  type McpToolLike,
} from "../src/grok.ts";

const KEY = "msk_grok_test";

async function mcpEnv() {
  const t = createTestDb();
  t.raw.prepare("INSERT INTO api_keys (user_id, key_hash, label) VALUES ('alice', ?, 'test')").run(await sha256Hex(KEY));
  const env = { DB: t.asD1(), DEFAULT_TIMEZONE: "UTC" };
  let id = 1;
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const res = await handleRequest(
      new Request("https://example.test/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${KEY}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }),
      }),
      env,
    );
    return ((await res.json()) as any).result;
  };
  const tools = (await rpc("tools/list", {})).tools as McpToolLike[];
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc("tools/call", { name, arguments: args });
    return (r.content as { text: string }[]).map((c) => c.text).join("\n");
  };
  return { tools, callTool };
}

/** Scripted fake of POST /responses: each call returns the next canned response. */
function fakeXai(responses: unknown[]) {
  const requests: any[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(String(init.body)) });
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return new Response(JSON.stringify(next), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

describe("toGrokTools", () => {
  test("把 MCP 工具轉成 Responses API 的扁平 function tool", async () => {
    const { tools } = await mcpEnv();
    const grokTools = toGrokTools(tools);
    assert.equal(grokTools.length, 7);
    const create = grokTools.find((t) => t.name === "create_milestone")!;
    assert.equal(create.type, "function");
    assert.equal((create.parameters as any).type, "object");
    assert.ok((create.parameters as any).properties.target_date);
    assert.deepEqual((create.parameters as any).required.sort(), ["target_date", "title"]);
    assert.match(create.description!, /countdown/);
  });
});

describe("runGrokAgent", () => {
  test("執行 Grok 要求的工具、回傳結果，直到 Grok 用文字回答", async () => {
    const { tools, callTool } = await mcpEnv();
    const { fetchImpl, requests } = fakeXai([
      {
        id: "resp_1",
        output: [
          {
            type: "function_call",
            call_id: "call_a",
            name: "create_milestone",
            arguments: JSON.stringify({ title: "Driving test", target_date: "2099-08-08", pinned: true }),
          },
        ],
      },
      {
        id: "resp_2",
        output: [{ type: "function_call", call_id: "call_b", name: "list_milestones", arguments: '{"pinned_only":true}' }],
      },
      { id: "resp_3", output: [{ type: "message", content: [{ type: "output_text", text: "Your driving test is pinned." }] }] },
    ]);

    const seen: string[] = [];
    const result = await runGrokAgent({
      apiKey: "xai-test",
      baseUrl: "https://xai.example/v1/",
      prompt: "Pin my driving test on 2099-08-08",
      tools,
      callTool,
      fetchImpl,
      onToolCall: (c) => seen.push(c.name),
    });

    assert.equal(result.text, "Your driving test is pinned.");
    assert.deepEqual(seen, ["create_milestone", "list_milestones"]);
    assert.match(result.toolCalls[0]!.output, /^Created: 📌 #1 Driving test/);
    assert.match(result.toolCalls[1]!.output, /^Pinned item:/);

    assert.equal(requests.length, 3);
    assert.equal(requests[0].url, "https://xai.example/v1/responses");
    assert.equal(requests[0].headers.authorization, "Bearer xai-test");
    assert.equal(requests[0].body.model, "grok-4.7");
    assert.equal(requests[0].body.tools.length, 7);
    assert.equal(requests[1].body.previous_response_id, "resp_1");
    assert.deepEqual(requests[1].body.input[0].type, "function_call_output");
    assert.equal(requests[1].body.input[0].call_id, "call_a");
    assert.equal(requests[2].body.previous_response_id, "resp_2");
  });

  test("工具錯誤與壞掉的 JSON 參數會回給 Grok，而不是讓迴圈中斷", async () => {
    const { tools, callTool } = await mcpEnv();
    const { fetchImpl, requests } = fakeXai([
      {
        id: "r1",
        output: [
          { type: "function_call", call_id: "c1", name: "delete_milestone", arguments: '{"id": 42}' },
          { type: "function_call", call_id: "c2", name: "list_milestones", arguments: "{not json" },
        ],
      },
      { id: "r2", output_text: "Nothing to delete." },
    ]);
    const result = await runGrokAgent({ apiKey: "k", prompt: "delete 42", tools, callTool, fetchImpl });
    assert.equal(result.text, "Nothing to delete.");
    const outputs = requests[1].body.input.map((i: any) => i.output);
    assert.match(outputs[0], /Milestone #42 not found/);
    assert.match(outputs[1], /^Error:/);
  });

  test("超過 maxTurns 會丟出錯誤", async () => {
    const loop = { id: "r", output: [{ type: "function_call", call_id: "c", name: "list_milestones", arguments: "{}" }] };
    const { fetchImpl } = fakeXai([loop, loop, loop]);
    await assert.rejects(
      runGrokAgent({ apiKey: "k", prompt: "x", tools: [], callTool: async () => "ok", fetchImpl, maxTurns: 2 }),
      /did not finish within 2/,
    );
  });

  test("xAI 回非 2xx 時丟出 GrokApiError", async () => {
    const fetchImpl = (async () => new Response("bad key", { status: 401 })) as unknown as typeof fetch;
    await assert.rejects(
      runGrokAgent({ apiKey: "k", prompt: "x", tools: [], callTool: async () => "", fetchImpl }),
      (err: unknown) => err instanceof GrokApiError && err.status === 401,
    );
  });
});

describe("remote MCP request", () => {
  test("使用 xAI remote MCP tool 格式", () => {
    const body = buildRemoteMcpRequest({ prompt: "hi", serverUrl: "https://m.example/mcp", apiKey: "msk_x" }) as any;
    assert.equal(body.model, "grok-4.7");
    assert.deepEqual(body.tools[0], {
      type: "mcp",
      server_url: "https://m.example/mcp",
      server_label: "milestones",
      server_description: "Countdowns, count-ups and milestone checklists",
      authorization: "msk_x",
    });
  });

  test("responseText 會串接 message 內容", () => {
    assert.equal(
      responseText({ id: "x", output: [{ type: "message", content: [{ type: "output_text", text: "a" }, { type: "output_text", text: "b" }] }] }),
      "ab",
    );
  });
});
