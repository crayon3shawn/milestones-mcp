/**
 * Talk to your milestones with Grok.
 *
 *   XAI_API_KEY=xai-... MILESTONES_API_KEY=msk_... npm run grok -- "How many days until my exam?"
 *
 * Default (bridge) mode connects to the MCP server itself — works with `npm run dev`
 * on localhost — and lets Grok call its tools via function calling.
 *
 * --remote hands the server URL to xAI's remote MCP tool instead, so Grok calls the
 * server directly. That needs a publicly reachable URL (your deployed Worker).
 *
 * Env:
 *   XAI_API_KEY          required
 *   MILESTONES_API_KEY   required (an msk_... key or your API_KEY secret)
 *   MILESTONES_MCP_URL   default http://localhost:8787/mcp
 *   GROK_MODEL           default grok-4.7
 *   XAI_BASE_URL         default https://api.grok.com/v1
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  buildRemoteMcpRequest,
  postResponses,
  responseText,
  runGrokAgent,
  type McpToolLike,
} from "../src/grok.ts";

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing ${name}. See the header of examples/grok-agent.ts.`);
    process.exit(1);
  }
  return v;
}

const args: string[] = process.argv.slice(2);
const remote = args.includes("--remote");
const prompt = args.filter((a) => a !== "--remote").join(" ") || "What is my pinned countdown, and how long is left?";

const xaiKey = need("XAI_API_KEY");
const mcpKey = need("MILESTONES_API_KEY");
const mcpUrl = process.env.MILESTONES_MCP_URL || "http://localhost:8787/mcp";
const model = process.env.GROK_MODEL || undefined;
const baseUrl = process.env.XAI_BASE_URL || undefined;

if (remote) {
  if (/localhost|127\.0\.0\.1/.test(mcpUrl)) {
    console.error("--remote needs a public MILESTONES_MCP_URL (Grok's servers cannot reach localhost).");
    process.exit(1);
  }
  const res = await postResponses(buildRemoteMcpRequest({ model, prompt, serverUrl: mcpUrl, apiKey: mcpKey }), {
    apiKey: xaiKey,
    baseUrl,
  });
  console.log(responseText(res));
} else {
  const client = new Client({ name: "grok-agent-example", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { authorization: `Bearer ${mcpKey}` } },
    }),
  );
  try {
    const { tools } = await client.listTools();
    const result = await runGrokAgent({
      apiKey: xaiKey,
      model,
      baseUrl,
      prompt,
      tools: tools as McpToolLike[],
      callTool: async (name, toolArgs) => {
        const r = await client.callTool({ name, arguments: toolArgs });
        const content = (r.content ?? []) as { type: string; text?: string }[];
        const text = content
          .filter((c) => c.type === "text")
          .map((c) => c.text)
          .join("\n");
        return r.isError ? `Error: ${text}` : text;
      },
      onToolCall: (c) => console.error(`→ ${c.name} ${JSON.stringify(c.arguments)}`),
    });
    console.log(result.text);
  } finally {
    await client.close();
  }
}
