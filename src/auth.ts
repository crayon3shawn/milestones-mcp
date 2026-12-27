/**
 * API key verification: Authorization: Bearer <key> or x-api-key.
 * The key is SHA-256 hashed and looked up as a non-revoked key_hash in D1 api_keys;
 * an API_KEY Workers secret can serve as a single-user fallback (maps to SINGLE_USER_ID).
 */
import { ensureUser } from "./db.ts";

export interface AuthEnv {
  DB: D1Database;
  API_KEY?: string;
  SINGLE_USER_ID?: string;
}

/** last_used_at 最多每 5 分鐘更新一次。 */
export const LAST_USED_THROTTLE_MS = 5 * 60_000;

export interface AuthResult {
  userId: string;
  via: "d1" | "secret";
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compare every character without early exit (constant time for equal lengths). */
export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function extractApiKey(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth) {
    // 接受 "Bearer <key>"、重複的 "Bearer Bearer <key>"，以及沒有 scheme 的 "<key>"
    // （xAI remote MCP 的 authorization 欄位未載明是否會自動加上 Bearer）
    let value = auth.trim();
    while (/^Bearer\s+/i.test(value)) value = value.replace(/^Bearer\s+/i, "").trim();
    if (value && !/\s/.test(value) && !/^Bearer$/i.test(value)) return value;
  }
  const header = request.headers.get("x-api-key");
  if (header?.trim()) return header.trim();
  return null;
}

export async function authenticate(request: Request, env: AuthEnv): Promise<AuthResult | null> {
  const key = extractApiKey(request);
  if (!key || key.length > 512) return null;
  const hash = await sha256Hex(key);

  const row = await env.DB.prepare(
    "SELECT id, user_id, key_hash, last_used_at FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
  )
    .bind(hash)
    .first<{ id: number; user_id: string; key_hash: string; last_used_at: string | null }>();
  if (row && constantTimeEqual(row.key_hash, hash)) {
    // 節流：每把 key 最多每 LAST_USED_THROTTLE_MS 寫一次，避免每個請求都產生 D1 寫入
    const now = Date.now();
    const last = row.last_used_at ? Date.parse(row.last_used_at) : NaN;
    if (!(now - last < LAST_USED_THROTTLE_MS)) {
      await env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
        .bind(new Date(now).toISOString(), row.id)
        .run();
    }
    return { userId: row.user_id, via: "d1" };
  }

  if (env.API_KEY) {
    const expected = await sha256Hex(env.API_KEY);
    if (constantTimeEqual(expected, hash)) {
      const userId = env.SINGLE_USER_ID || "owner";
      await ensureUser(env.DB, userId);
      return { userId, via: "secret" };
    }
  }
  return null;
}
