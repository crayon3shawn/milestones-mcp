/**
 * Cloudflare Worker entry: stateless Streamable HTTP MCP server.
 * Each request gets a fresh McpServer + transport (sessionIdGenerator: undefined, enableJsonResponse: true).
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticate } from "./auth.ts";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.ts";

export interface Env {
  DB: D1Database;
  /** Optional single-user fallback key (wrangler secret put API_KEY) */
  API_KEY?: string;
  /** User id the API_KEY fallback maps to */
  SINGLE_USER_ID?: string;
  /** Default IANA time zone; Australia/Brisbane when unset */
  DEFAULT_TIMEZONE?: string;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, x-api-key, mcp-session-id, mcp-protocol-version, last-event-id",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version",
  "Access-Control-Max-Age": "86400",
};

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return withCors(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8", ...extra },
    }),
  );
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return withCors(new Response(null, { status: 204 }));
  }

  if (url.pathname === "/" || url.pathname === "/health") {
    return json({ ok: true, name: SERVER_NAME, version: SERVER_VERSION, mcp: "/mcp" });
  }

  if (url.pathname !== "/mcp") {
    return json({ error: "not_found" }, 404);
  }

  if (!["GET", "POST", "DELETE"].includes(request.method)) {
    return json({ error: "method_not_allowed" }, 405, { Allow: "GET, POST, DELETE, OPTIONS" });
  }

  let auth;
  try {
    auth = await authenticate(request, env);
  } catch (err) {
    console.error("auth error", err);
    return json({ error: "auth_unavailable" }, 500);
  }
  if (!auth) {
    return json(
      { error: "unauthorized", message: "A valid API key is required (Authorization: Bearer <key> or x-api-key)" },
      401,
      { "WWW-Authenticate": 'Bearer realm="milestones-mcp"' },
    );
  }

  const server = createServer({
    db: env.DB,
    userId: auth.userId,
    defaultTimezone: env.DEFAULT_TIMEZONE,
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    const res = await transport.handleRequest(request);
    return withCors(res);
  } catch (err) {
    console.error("mcp error", err);
    return json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null }, 500);
  } finally {
    // In JSON response mode the response is complete once handleRequest returns, so it is safe to close
    await server.close().catch(() => {});
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
