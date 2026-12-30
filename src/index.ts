/**
 * Cloudflare Worker 入口：無狀態 Streamable HTTP MCP server。
 * 每個請求都建立新的 McpServer + transport（sessionIdGenerator: undefined、enableJsonResponse: true）。
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { type AccessEnv, verifyAccessJwt } from "./access.ts";
import { authenticate, type AuthResult } from "./auth.ts";
import { buildDashboardData, dashboardCsp, dashboardHtml } from "./dashboard.ts";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.ts";

export interface Env extends AccessEnv {
  DB: D1Database;
  /** 可選：單人模式 fallback key（wrangler secret put API_KEY） */
  API_KEY?: string;
  /** API_KEY fallback 對應的使用者 id */
  SINGLE_USER_ID?: string;
  /** Default IANA time zone; UTC when unset */
  DEFAULT_TIMEZONE?: string;
  /** User whose data /dashboard shows; falls back to SINGLE_USER_ID, then "owner" */
  DASHBOARD_USER_ID?: string;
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

const DASHBOARD_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

function forbidden(): Response {
  return new Response(JSON.stringify({ error: "forbidden" }), {
    status: 403,
    headers: { "content-type": "application/json; charset=utf-8", ...DASHBOARD_HEADERS },
  });
}

/** Absolute dashboard URL for the chat card's "Open full view" link. */
export function dashboardUrlFor(request: Request): string {
  return `${new URL(request.url).origin}/dashboard`;
}

/**
 * Read-only web dashboard. No CORS: same-origin only, behind Cloudflare Access,
 * and the Access JWT is re-verified here (fail closed with 403).
 */
export async function handleDashboard(
  request: Request,
  env: Env,
  fetchImpl?: (input: string) => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url);
  const identity = await verifyAccessJwt(request, env, fetchImpl);
  if (!identity) return forbidden();
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD", ...DASHBOARD_HEADERS } });
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/dashboard") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const nonce = btoa(String.fromCharCode(...bytes));
    return new Response(dashboardHtml(nonce), {
      headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": dashboardCsp(nonce), ...DASHBOARD_HEADERS },
    });
  }
  if (path === "/dashboard/api/milestones") {
    try {
      const userId = env.DASHBOARD_USER_ID || env.SINGLE_USER_ID || "owner";
      const data = await buildDashboardData(env.DB, userId, env.DEFAULT_TIMEZONE);
      return new Response(JSON.stringify(data), {
        headers: { "content-type": "application/json; charset=utf-8", ...DASHBOARD_HEADERS },
      });
    } catch (err) {
      console.error("dashboard error", err);
      return new Response(JSON.stringify({ error: "internal_error" }), {
        status: 500,
        headers: { "content-type": "application/json; charset=utf-8", ...DASHBOARD_HEADERS },
      });
    }
  }
  return new Response(JSON.stringify({ error: "not_found" }), {
    status: 404,
    headers: { "content-type": "application/json; charset=utf-8", ...DASHBOARD_HEADERS },
  });
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  // Dashboard is checked before OPTIONS/CORS handling so it never gets permissive CORS headers.
  if (url.pathname === "/dashboard" || url.pathname.startsWith("/dashboard/")) {
    return handleDashboard(request, env);
  }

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

  let auth: AuthResult | null;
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
    dashboardUrl: dashboardUrlFor(request),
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
    // JSON 回應模式下，handleRequest 回傳時回應已完成，可直接關閉
    await server.close().catch(() => {});
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
