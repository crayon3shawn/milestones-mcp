/**
 * Cloudflare Access JWT verification and /dashboard protection (fail closed).
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { clearAccessCertsCache, verifyAccessJwt } from "../src/access.ts";
import { handleDashboard, handleRequest, type Env } from "../src/index.ts";
import { createTestDb } from "./helpers/d1.ts";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-tag-123";

const keyPair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const otherPair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const jwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: "k1" };

let certFetches = 0;
const fetchCerts = async (url: string) => {
  certFetches++;
  assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
  return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } });
};

const b64url = (b: Uint8Array | string) =>
  Buffer.from(typeof b === "string" ? new TextEncoder().encode(b) : b).toString("base64url");

async function sign(claims: Record<string, unknown>, key: CryptoKey = keyPair.privateKey, kid = "k1"): Promise<string> {
  const head = b64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const body = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}

const nowS = () => Math.floor(Date.now() / 1000);
const good = () => ({ aud: [AUD], email: "me@example.com", sub: "u1", iss: `https://${TEAM}`, exp: nowS() + 600, iat: nowS() });
const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
const req = (jwt?: string, path = "/dashboard") =>
  new Request(`https://w.example.workers.dev${path}`, jwt ? { headers: { "Cf-Access-Jwt-Assertion": jwt } } : {});

beforeEach(() => {
  clearAccessCertsCache();
  certFetches = 0;
});

describe("verifyAccessJwt", () => {
  test("valid token returns the identity", async () => {
    const id = await verifyAccessJwt(req(await sign(good())), env, fetchCerts);
    assert.deepEqual(id, { email: "me@example.com", sub: "u1" });
  });

  test("string aud is accepted; certs are cached", async () => {
    const t = await sign({ ...good(), aud: AUD });
    assert.ok(await verifyAccessJwt(req(t), env, fetchCerts));
    assert.ok(await verifyAccessJwt(req(t), env, fetchCerts));
    assert.equal(certFetches, 1);
  });

  test("wrong aud is rejected", async () => {
    assert.equal(await verifyAccessJwt(req(await sign({ ...good(), aud: ["other"] })), env, fetchCerts), null);
  });

  test("expired token is rejected", async () => {
    assert.equal(await verifyAccessJwt(req(await sign({ ...good(), exp: nowS() - 120 })), env, fetchCerts), null);
  });

  test("missing exp, wrong issuer, bad signature, alg none and garbage are rejected", async () => {
    const { exp: _e, ...noExp } = good();
    assert.equal(await verifyAccessJwt(req(await sign(noExp)), env, fetchCerts), null);
    assert.equal(await verifyAccessJwt(req(await sign({ ...good(), iss: "https://evil.example" })), env, fetchCerts), null);
    assert.equal(await verifyAccessJwt(req(await sign(good(), otherPair.privateKey)), env, fetchCerts), null);
    const none = `${b64url(JSON.stringify({ alg: "none" }))}.${b64url(JSON.stringify(good()))}.`;
    assert.equal(await verifyAccessJwt(req(none), env, fetchCerts), null);
    assert.equal(await verifyAccessJwt(req("not.a.jwt"), env, fetchCerts), null);
  });

  test("missing header is rejected without fetching certs", async () => {
    assert.equal(await verifyAccessJwt(req(), env, fetchCerts), null);
    assert.equal(certFetches, 0);
  });

  test("unset vars fail closed", async () => {
    const t = await sign(good());
    assert.equal(await verifyAccessJwt(req(t), {}, fetchCerts), null);
    assert.equal(await verifyAccessJwt(req(t), { ACCESS_TEAM_DOMAIN: TEAM }, fetchCerts), null);
    assert.equal(await verifyAccessJwt(req(t), { ACCESS_AUD: AUD }, fetchCerts), null);
    assert.equal(certFetches, 0);
  });

  test("certs endpoint failure fails closed", async () => {
    const t = await sign(good());
    assert.equal(await verifyAccessJwt(req(t), env, async () => new Response("no", { status: 500 })), null);
  });
});

describe("/dashboard protection", () => {
  const fullEnv = (over: Partial<Env> = {}): Env => ({ DB: createTestDb().asD1(), ...env, ...over });

  for (const path of ["/dashboard", "/dashboard/api/milestones"]) {
    test(`${path}: missing JWT -> 403`, async () => {
      const res = await handleDashboard(req(undefined, path), fullEnv(), fetchCerts);
      assert.equal(res.status, 403);
    });
    test(`${path}: vars unset -> 403 even with a valid JWT`, async () => {
      const res = await handleDashboard(req(await sign(good()), path), fullEnv({ ACCESS_TEAM_DOMAIN: undefined, ACCESS_AUD: undefined }), fetchCerts);
      assert.equal(res.status, 403);
    });
    test(`${path}: wrong aud / expired -> 403`, async () => {
      for (const claims of [{ ...good(), aud: ["x"] }, { ...good(), exp: nowS() - 120 }]) {
        assert.equal((await handleDashboard(req(await sign(claims), path), fullEnv(), fetchCerts)).status, 403);
      }
    });
  }

  test("handleRequest routes /dashboard through the guard (no JWT -> 403, no CORS)", async () => {
    for (const method of ["GET", "OPTIONS", "POST"]) {
      const res = await handleRequest(new Request("https://w.example.workers.dev/dashboard/api/milestones", { method }), fullEnv());
      assert.equal(res.status, 403);
      assert.equal(res.headers.get("access-control-allow-origin"), null);
    }
  });

  test("valid JWT: page has a nonce CSP, API returns read-only data", async () => {
    const e = fullEnv({ SINGLE_USER_ID: "owner" });
    const page = await handleDashboard(req(await sign(good())), e, fetchCerts);
    assert.equal(page.status, 200);
    const csp = page.headers.get("content-security-policy")!;
    const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
    const html = await page.text();
    assert.match(html, new RegExp(`<script nonce="${nonce.replace(/[+/=]/g, "\\$&")}">`));
    assert.match(html, /role="dialog"/);
    assert.doesNotMatch(html, /method: "POST"|create_milestone|delete/);

    const api = await handleDashboard(req(await sign(good()), "/dashboard/api/milestones"), e, fetchCerts);
    assert.equal(api.status, 200);
    const data = (await api.json()) as any;
    assert.deepEqual(data.counts, { total: 0, upcoming: 0, past: 0, archived: 0 });

    const post = await handleDashboard(
      new Request("https://w.example.workers.dev/dashboard/api/milestones", { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await sign(good()) } }),
      e,
      fetchCerts,
    );
    assert.equal(post.status, 405);
  });
});
