import test from "node:test";
import assert from "node:assert/strict";
import {
  createSessionCredentials, sha256Hex, verifyCsrfRequest, SESSION_COOKIE_OPTIONS,
} from "../../src/security/session-security.mjs";

test("session and CSRF credentials are independent opaque values", async () => {
  const credentials = await createSessionCredentials();
  assert.equal(credentials.sessionToken.length >= 40, true);
  assert.equal(credentials.csrfToken.length >= 40, true);
  assert.notEqual(credentials.sessionToken, credentials.csrfToken);
  assert.equal(credentials.sessionIdHash, await sha256Hex(credentials.sessionToken));
  assert.equal(credentials.csrfTokenHash, await sha256Hex(credentials.csrfToken));
});

test("valid state-changing request requires trusted Origin and session CSRF token", async () => {
  const token = "csrf-example-token";
  const request = new Request("https://admin.example/api/action", {
    method: "POST",
    headers: { Origin: "https://admin.example", "X-CSRF-Token": token },
  });
  assert.equal(await verifyCsrfRequest(request, "https://admin.example", await sha256Hex(token)), true);
});

test("rejects absent, null, malformed, and untrusted Origin", async () => {
  const hash = await sha256Hex("token");
  for (const origin of [undefined, "null", "not-an-origin", "https://attacker.example", "https://admin.example/untrusted-path"]) {
    const headers = { "X-CSRF-Token": "token" };
    if (origin !== undefined) headers.Origin = origin;
    const request = new Request("https://admin.example/api/action", { method: "POST", headers });
    assert.equal(await verifyCsrfRequest(request, "https://admin.example", hash), false);
  }
});

test("rejects missing, wrong, and session-mismatched CSRF tokens", async () => {
  const hash = await sha256Hex("expected");
  const noToken = new Request("https://admin.example/api/action", { method: "POST", headers: { Origin: "https://admin.example" } });
  const wrong = new Request("https://admin.example/api/action", { method: "POST", headers: { Origin: "https://admin.example", "X-CSRF-Token": "wrong" } });
  assert.equal(await verifyCsrfRequest(noToken, "https://admin.example", hash), false);
  assert.equal(await verifyCsrfRequest(wrong, "https://admin.example", hash), false);
});

test("does not apply CSRF helper to safe methods", async () => {
  const request = new Request("https://admin.example/api/action", { method: "GET" });
  assert.equal(await verifyCsrfRequest(request, "https://admin.example", await sha256Hex("token")), false);
});

test("session cookie is HttpOnly, Secure and strict same-site", () => {
  assert.deepEqual(SESSION_COOKIE_OPTIONS, { httpOnly: true, secure: true, sameSite: "Strict", path: "/" });
});
