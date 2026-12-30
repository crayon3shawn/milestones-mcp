/**
 * Cloudflare Access JWT verification for /dashboard and /dashboard/api/*.
 *
 * Access sits in front of the workers.dev hostname; the Worker re-verifies the
 * Cf-Access-Jwt-Assertion header (RS256, keys from https://<team>/cdn-cgi/access/certs,
 * aud must contain ACCESS_AUD, exp/nbf checked). Fails closed: unset vars, a missing
 * header or any verification failure yields null, and the caller answers 403.
 */

export interface AccessEnv {
  /** e.g. "myteam.cloudflareaccess.com" */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application */
  ACCESS_AUD?: string;
}

export interface AccessIdentity {
  email: string | null;
  sub: string | null;
}

interface Jwk extends JsonWebKey {
  kid?: string;
}

type FetchLike = (input: string) => Promise<Response>;

const CERTS_TTL_MS = 10 * 60_000;
const CLOCK_SKEW_S = 60;
const certsCache = new Map<string, { at: number; keys: Jwk[] }>();

/** Test hook: forget cached signing keys. */
export function clearAccessCertsCache(): void {
  certsCache.clear();
}

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function normalizeTeamDomain(v: string): string | null {
  const host = v.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return /^[a-z0-9.-]+$/i.test(host) ? host : null;
}

async function loadKeys(team: string, fetchImpl: FetchLike, force: boolean): Promise<Jwk[]> {
  const hit = certsCache.get(team);
  if (!force && hit && Date.now() - hit.at < CERTS_TTL_MS) return hit.keys;
  const res = await fetchImpl(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`certs fetch failed: ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  certsCache.set(team, { at: Date.now(), keys });
  return keys;
}

export async function verifyAccessJwt(
  request: Request,
  env: AccessEnv,
  fetchImpl: FetchLike = (u) => fetch(u),
  nowMs: number = Date.now(),
): Promise<AccessIdentity | null> {
  const team = env.ACCESS_TEAM_DOMAIN ? normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN) : null;
  const aud = env.ACCESS_AUD?.trim();
  if (!team || !aud) return null;

  const token = request.headers.get("cf-access-jwt-assertion")?.trim();
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, sig] = parts as [string, string, string];
  const header = b64urlJson(h);
  const payload = b64urlJson(p);
  if (!header || !payload || header.alg !== "RS256") return null;

  // Claims first (cheap), then signature.
  const now = Math.floor(nowMs / 1000);
  if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_S <= now) return null;
  if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_S > now) return null;
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) return null;
  if (typeof payload.iss === "string" && payload.iss !== `https://${team}`) return null;

  const kid = typeof header.kid === "string" ? header.kid : null;
  try {
    let keys = await loadKeys(team, fetchImpl, false);
    let candidates = keys.filter((k) => k.kty === "RSA" && (!kid || k.kid === kid));
    if (!candidates.length) {
      // Key rotation: refresh once.
      keys = await loadKeys(team, fetchImpl, true);
      candidates = keys.filter((k) => k.kty === "RSA" && (!kid || k.kid === kid));
    }
    const data = new TextEncoder().encode(`${h}.${p}`);
    const signature = b64urlBytes(sig);
    for (const jwk of candidates) {
      const key = await crypto.subtle.importKey(
        "jwk",
        { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, data)) {
        return {
          email: typeof payload.email === "string" ? payload.email : null,
          sub: typeof payload.sub === "string" ? payload.sub : null,
        };
      }
    }
  } catch (err) {
    console.error("access verify error", err);
  }
  return null;
}
