/**
 * API key 驗證：Authorization: Bearer <key> 或 x-api-key。
 * key 先做 SHA-256，再到 D1 api_keys 查詢未撤銷的 key_hash；
 * 另可用 API_KEY Workers secret 作為單人模式 fallback（對應 SINGLE_USER_ID）。
 */
import { ensureUser } from "./db.ts";

export interface AuthEnv {
  DB: D1Database;
  API_KEY?: string;
  SINGLE_USER_ID?: string;
}

export interface AuthResult {
  userId: string;
  via: "d1" | "secret";
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 長度相同時逐字元比較，不提早中斷。 */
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
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m && m[1]!.trim()) return m[1]!.trim();
  }
  const header = request.headers.get("x-api-key");
  if (header && header.trim()) return header.trim();
  return null;
}

export async function authenticate(request: Request, env: AuthEnv): Promise<AuthResult | null> {
  const key = extractApiKey(request);
  if (!key || key.length > 512) return null;
  const hash = await sha256Hex(key);

  const row = await env.DB.prepare(
    "SELECT id, user_id, key_hash FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
  )
    .bind(hash)
    .first<{ id: number; user_id: string; key_hash: string }>();
  if (row && constantTimeEqual(row.key_hash, hash)) {
    await env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), row.id)
      .run();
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
