import test from "node:test";
import assert from "node:assert/strict";
import { verifyCloudflareAccessJwt } from "../../src/security/cloudflare-access.mjs";

const encoder = new TextEncoder();
const encode = (value) => {
  const bytes = encoder.encode(typeof value === "string" ? value : JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
};

async function signedToken(pair, claims) {
  const header = encode({ alg: "RS256", typ: "JWT", kid: "test-key" });
  const payload = encode(claims);
  const input = header + "." + payload;
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", pair.privateKey, encoder.encode(input),
  ));
  let binary = "";
  for (const byte of signature) binary += String.fromCharCode(byte);
  return input + "." + btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function setup() {
  const pair = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  jwk.kid = "test-key";
  jwk.use = "sig";
  jwk.alg = "RS256";
  const fetcher = async (url) => {
    assert.equal(url, "https://nexora-test.cloudflareaccess.com/cdn-cgi/access/certs");
    return Response.json({ keys: [jwk] });
  };
  return { pair, fetcher };
}

const claims = (overrides = {}) => ({
  iss: "https://nexora-test.cloudflareaccess.com",
  aud: ["nexora-admin-audience"],
  sub: "access-subject-1",
  email: "ADMIN@example.com",
  exp: 2_000_000_000,
  ...overrides,
});

test("accepts a correctly signed Cloudflare Access JWT and normalizes email", async () => {
  const { pair, fetcher } = await setup();
  const token = await signedToken(pair, claims());
  const identity = await verifyCloudflareAccessJwt(token, {
    teamDomain: "nexora-test.cloudflareaccess.com",
    audience: "nexora-admin-audience",
    fetcher,
    nowSeconds: 1_900_000_000,
  });
  assert.equal(identity.email, "admin@example.com");
  assert.equal(identity.subject, "access-subject-1");
});

test("rejects a wrong issuer and wrong audience before key retrieval", async () => {
  const { pair } = await setup();
  const tokenIssuer = await signedToken(pair, claims({ iss: "https://attacker.example" }));
  await assert.rejects(() => verifyCloudflareAccessJwt(tokenIssuer, {
    teamDomain: "nexora-test.cloudflareaccess.com", audience: "nexora-admin-audience",
    fetcher: async () => { throw new Error("must_not_fetch"); }, nowSeconds: 1_900_000_000,
  }), /issuer_rejected/);
  const tokenAudience = await signedToken(pair, claims({ aud: ["wrong-audience"] }));
  await assert.rejects(() => verifyCloudflareAccessJwt(tokenAudience, {
    teamDomain: "nexora-test.cloudflareaccess.com", audience: "nexora-admin-audience",
    fetcher: async () => { throw new Error("must_not_fetch"); }, nowSeconds: 1_900_000_000,
  }), /audience_rejected/);
});

test("rejects expired, malformed, and signature-tampered tokens", async () => {
  const { pair, fetcher } = await setup();
  const expired = await signedToken(pair, claims({ exp: 1_899_999_000 }));
  const config = {
    teamDomain: "nexora-test.cloudflareaccess.com", audience: "nexora-admin-audience",
    fetcher, nowSeconds: 1_900_000_000,
  };
  await assert.rejects(() => verifyCloudflareAccessJwt(expired, config), /expired/);
  await assert.rejects(() => verifyCloudflareAccessJwt("not.a.jwt", config), /invalid/);
  const valid = await signedToken(pair, claims());
  const [header, payload, signature] = valid.split(".");
  const tamperedCharacter = signature[10] === "A" ? "B" : "A";
  const tamperedSignature = signature.slice(0, 10) + tamperedCharacter + signature.slice(11);
  const tampered = `${header}.${payload}.${tamperedSignature}`;
  await assert.rejects(() => verifyCloudflareAccessJwt(tampered, config), /signature_invalid/);
});

test("rejects unsafe team-domain configuration", async () => {
  await assert.rejects(() => verifyCloudflareAccessJwt("a".repeat(20), {
    teamDomain: "https://attacker.example/path", audience: "nexora-admin-audience",
  }), /team_domain/);
});
