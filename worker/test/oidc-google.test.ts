// Google ID-token checks in detail (audience list, azp, issuer forms, expiry / iat skew, nonce,
// email_verified) and a guard that wrangler.toml never blanks the sign-in client ids on deploy.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { toB64url } from "../src/auth";
import { audiencesFor, clearJwksCache, emailVerified, PROVIDERS, providerEnabled, verifyIdToken } from "../src/oidc";
import { jsonRes, makeEnv, mockFetch } from "./helpers";

const NOW = Date.UTC(2026, 11, 20, 20, 0, 0);
const NOW_S = Math.floor(NOW / 1000);
const WEB_ID = "111-web.apps.googleusercontent.com";
const OTHER_ID = "222-other.apps.googleusercontent.com";
const NONCE = "nonce-abcdefghijklmnopqrstuvwx";

let priv: CryptoKey;
let jwk: JsonWebKey;

async function sign(claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const enc = (o: unknown) => toB64url(new TextEncoder().encode(JSON.stringify(o)));
  const h = enc({ alg: "RS256", kid: "k1", typ: "JWT", ...header });
  const p = enc(claims);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", priv, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${toB64url(new Uint8Array(sig))}`;
}

const claims = (extra: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: WEB_ID,
  azp: WEB_ID,
  sub: "1234567890",
  email: "someone@gmail.com",
  email_verified: true,
  iat: NOW_S - 5,
  exp: NOW_S + 3600,
  nonce: NONCE,
  ...extra,
});

const fetchKeys = () => mockFetch([[PROVIDERS.google.jwksUrl, () => jsonRes({ keys: [{ ...jwk, kid: "k1", alg: "RS256", use: "sig" }] })]]).f;
const verify = async (c: Record<string, unknown>, audiences = [WEB_ID], header: Record<string, unknown> = {}) =>
  verifyIdToken("google", await sign(c, header), { audiences, nonce: NONCE, f: fetchKeys(), now: NOW });

describe("Google ID token verification", () => {
  beforeEach(async () => {
    clearJwksCache();
    if (!priv) {
      const pair = (await crypto.subtle.generateKey(
        { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
        true,
        ["sign", "verify"],
      )) as CryptoKeyPair;
      priv = pair.privateKey;
      jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
    }
  });

  it("accepts a normal Google Identity Services token", async () => {
    expect((await verify(claims()))?.sub).toBe("1234567890");
  });

  it("accepts both issuer forms Google uses, and nothing else", async () => {
    expect(await verify(claims({ iss: "accounts.google.com" }))).not.toBeNull();
    expect(await verify(claims({ iss: "https://accounts.google.com/" }))).toBeNull();
    expect(await verify(claims({ iss: "https://appleid.apple.com" }))).toBeNull();
  });

  it("checks the audience against every configured client id", async () => {
    expect(await verify(claims(), [OTHER_ID])).toBeNull();
    expect(await verify(claims({ aud: OTHER_ID, azp: OTHER_ID }), [WEB_ID, OTHER_ID])).not.toBeNull();
  });

  it("multi-audience tokens need an azp that is ours", async () => {
    expect(await verify(claims({ aud: [WEB_ID, "evil.apps.googleusercontent.com"], azp: "evil.apps.googleusercontent.com" }))).toBeNull();
    expect(await verify(claims({ aud: [WEB_ID, "evil.apps.googleusercontent.com"], azp: undefined }))).toBeNull();
    expect(await verify(claims({ aud: [WEB_ID, "x.apps.googleusercontent.com"], azp: WEB_ID }))).not.toBeNull();
  });

  it("single-audience tokens from a native client (azp = the app, aud = web id) still verify", async () => {
    expect(await verify(claims({ azp: "333-android.apps.googleusercontent.com" }))).not.toBeNull();
  });

  it("enforces expiry and issued-at with 60 s of clock skew", async () => {
    expect(await verify(claims({ exp: NOW_S - 30 }))).not.toBeNull(); // within skew
    expect(await verify(claims({ exp: NOW_S - 61 }))).toBeNull();
    expect(await verify(claims({ exp: undefined }))).toBeNull();
    expect(await verify(claims({ exp: String(NOW_S + 3600) }))).toBeNull();
    expect(await verify(claims({ iat: NOW_S + 300 }))).toBeNull(); // issued in the future
  });

  it("requires the exact one-time nonce and a subject", async () => {
    expect(await verify(claims({ nonce: undefined }))).toBeNull();
    expect(await verify(claims({ nonce: "other" }))).toBeNull();
    expect(await verify(claims({ sub: "" }))).toBeNull();
  });

  it("rejects malformed, oversized, unsigned or unknown-key tokens", async () => {
    const f = fetchKeys();
    expect(await verifyIdToken("google", "a.b", { audiences: [WEB_ID], nonce: NONCE, f, now: NOW })).toBeNull();
    expect(await verifyIdToken("google", "x".repeat(9000), { audiences: [WEB_ID], nonce: NONCE, f, now: NOW })).toBeNull();
    expect(await verifyIdToken("google", 42, { audiences: [WEB_ID], nonce: NONCE, f, now: NOW })).toBeNull();
    expect(await verify(claims(), [WEB_ID], { alg: "HS256" })).toBeNull();
    expect(await verify(claims(), [WEB_ID], { kid: "unknown" })).toBeNull();
    const good = await sign(claims());
    const [h, , s] = good.split(".");
    const tampered = `${h}.${toB64url(new TextEncoder().encode(JSON.stringify(claims({ sub: "attacker" }))))}.${s}`;
    expect(await verifyIdToken("google", tampered, { audiences: [WEB_ID], nonce: NONCE, f, now: NOW })).toBeNull();
  });

  it("treats only true / \"true\" as a verified email", () => {
    expect(emailVerified(claims() as never)).toBe(true);
    expect(emailVerified(claims({ email_verified: "true" }) as never)).toBe(true);
    expect(emailVerified(claims({ email_verified: false }) as never)).toBe(false);
    expect(emailVerified(claims({ email_verified: "false" }) as never)).toBe(false);
    expect(emailVerified(claims({ email_verified: undefined }) as never)).toBe(false);
  });
});

describe("GOOGLE_CLIENT_ID setting", () => {
  it("is read from the Worker environment (dashboard variable or secret), trimmed, comma-separated", () => {
    expect(providerEnabled("google", makeEnv({}))).toBe(false);
    expect(providerEnabled("google", makeEnv({ GOOGLE_CLIENT_ID: "  " }))).toBe(false);
    expect(audiencesFor("google", makeEnv({ GOOGLE_CLIENT_ID: ` ${WEB_ID} , ${OTHER_ID} ,` }))).toEqual([WEB_ID, OTHER_ID]);
  });

  it("wrangler.toml doesn't list the sign-in ids, so a deploy (keep_vars) never blanks a dashboard value", () => {
    const toml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "wrangler.toml"), "utf8");
    expect(toml).toMatch(/^keep_vars\s*=\s*true/m);
    for (const name of ["GOOGLE_CLIENT_ID", "APPLE_SERVICES_ID", "APPLE_BUNDLE_ID"]) {
      expect(toml).not.toMatch(new RegExp(`^\\s*${name}\\s*=`, "m"));
    }
  });
});
