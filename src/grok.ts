/**
 * Grok (xAI) integration helpers — used by examples/grok-agent.ts, not by the Worker.
 *
 * Two ways to let Grok drive this MCP server:
 *
 * 1. Remote MCP (simplest, needs a public URL): xAI's Responses API calls the
 *    deployed /mcp endpoint itself. See buildRemoteMcpRequest().
 * 2. Local bridge (works against `wrangler dev` on localhost): we list the MCP
 *    tools, hand them to Grok as function tools, and execute each function call
 *    through MCP ourselves. See runGrokAgent().
 *
 * Both speak the Responses API (POST {baseUrl}/responses). Dependencies such as
 * fetch and the MCP tool executor are injected, so the loop is unit-testable.
 */

export const DEFAULT_GROK_MODEL = "grok-4.7";
export const DEFAULT_XAI_BASE_URL = "https://api.grok.com/v1";

export const DEFAULT_INSTRUCTIONS =
  "You manage the user's Day Counts (future dates show the days left, past dates show \"Day N\" with the date itself as Day 1) through the provided tools. " +
  "Dates are YYYY-MM-DD. Prefer list_day_counts (pinned_only: true for the main one) before answering " +
  "questions about days, and confirm what you changed after creating or updating items.";

/** Minimal shape of an MCP tool as returned by tools/list. */
export interface McpToolLike {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** A function tool in Responses API format (flat, not nested under `function`). */
export interface GrokFunctionTool {
  type: "function";
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
}

export function toGrokTools(tools: McpToolLike[]): GrokFunctionTool[] {
  return tools.map((t) => {
    const tool: GrokFunctionTool = {
      type: "function",
      name: t.name,
      parameters: { type: "object", properties: {}, ...t.inputSchema },
    };
    if (t.description) tool.description = t.description;
    return tool;
  });
}

/** Request body for xAI's remote MCP tool: Grok connects to the deployed server directly. */
export function buildRemoteMcpRequest(opts: {
  model?: string;
  prompt: string;
  serverUrl: string;
  apiKey: string;
  instructions?: string;
}): Record<string, unknown> {
  return {
    model: opts.model ?? DEFAULT_GROK_MODEL,
    instructions: opts.instructions ?? DEFAULT_INSTRUCTIONS,
    input: [{ role: "user", content: opts.prompt }],
    tools: [
      {
        type: "mcp",
        server_url: opts.serverUrl,
        server_label: "day_count",
        server_description: "Day Counts: days left until a date, or which day it is since one",
        authorization: opts.apiKey,
      },
    ],
  };
}

interface ResponseOutputItem {
  type: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: { type: string; text?: string }[];
}

export interface GrokResponse {
  id: string;
  output?: ResponseOutputItem[];
  output_text?: string;
}

/** Concatenated assistant text of a Responses API result. */
export function responseText(res: GrokResponse): string {
  if (typeof res.output_text === "string" && res.output_text) return res.output_text;
  const parts: string[] = [];
  for (const item of res.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) if (c.type === "output_text" && c.text) parts.push(c.text);
  }
  return parts.join("");
}

export class GrokApiError extends Error {
  readonly status: number;
  constructor(status: number, body: string) {
    super(`xAI API ${status}: ${body.slice(0, 500)}`);
    this.status = status;
    this.name = "GrokApiError";
  }
}

export async function postResponses(
  body: Record<string, unknown>,
  opts: { apiKey: string; baseUrl?: string; fetchImpl?: typeof fetch },
): Promise<GrokResponse> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f(`${(opts.baseUrl ?? DEFAULT_XAI_BASE_URL).replace(/\/$/, "")}/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new GrokApiError(res.status, await res.text());
  return (await res.json()) as GrokResponse;
}

export interface ToolCallRecord {
  name: string;
  arguments: Record<string, unknown>;
  output: string;
}

export interface RunGrokAgentOptions {
  apiKey: string;
  prompt: string;
  tools: McpToolLike[];
  /** Executes one tool through MCP and returns the text Grok should see. */
  callTool: (name: string, args: Record<string, unknown>) => Promise<string>;
  model?: string;
  baseUrl?: string;
  instructions?: string;
  maxTurns?: number;
  fetchImpl?: typeof fetch;
  onToolCall?: (call: ToolCallRecord) => void;
}

/** Local bridge: Grok decides, we run the MCP tools, until Grok answers in text. */
export async function runGrokAgent(opts: RunGrokAgentOptions): Promise<{ text: string; toolCalls: ToolCallRecord[] }> {
  const tools = toGrokTools(opts.tools);
  const toolCalls: ToolCallRecord[] = [];
  const http = { apiKey: opts.apiKey, baseUrl: opts.baseUrl, fetchImpl: opts.fetchImpl };
  const maxTurns = opts.maxTurns ?? 8;

  let res = await postResponses(
    {
      model: opts.model ?? DEFAULT_GROK_MODEL,
      instructions: opts.instructions ?? DEFAULT_INSTRUCTIONS,
      input: [{ role: "user", content: opts.prompt }],
      tools,
    },
    http,
  );

  for (let turn = 0; turn < maxTurns; turn++) {
    const calls = (res.output ?? []).filter((o) => o.type === "function_call" && o.call_id && o.name);
    if (!calls.length) return { text: responseText(res), toolCalls };

    const outputs: Record<string, unknown>[] = [];
    for (const call of calls) {
      let args: Record<string, unknown> = {};
      let output: string;
      try {
        args = call.arguments ? (JSON.parse(call.arguments) as Record<string, unknown>) : {};
        output = await opts.callTool(call.name!, args);
      } catch (err) {
        output = `Error: ${err instanceof Error ? err.message : String(err)}`;
      }
      const record = { name: call.name!, arguments: args, output };
      toolCalls.push(record);
      opts.onToolCall?.(record);
      outputs.push({ type: "function_call_output", call_id: call.call_id, output });
    }

    res = await postResponses(
      { model: opts.model ?? DEFAULT_GROK_MODEL, previous_response_id: res.id, input: outputs, tools },
      http,
    );
  }
  throw new Error(`Grok did not finish within ${maxTurns} tool turns`);
}
