const decoder = new TextDecoder();

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("invalid_base64url");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function decodeJsonSegment(segment) {
  return JSON.parse(decoder.decode(decodeBase64Url(segment)));
}

function normalizeTeamDomain(value) {
  if (typeof value !== "string" || value.length === 0 || value.includes("/") || value.includes("@")) {
    throw new TypeError("invalid_access_team_domain");
  }
  const url = new URL("https://" + value);
  if (url.protocol !== "https:" || url.hostname !== value || url.port || url.pathname !== "/") {
    throw new TypeError("invalid_access_team_domain");
  }
  return url.hostname.toLowerCase();
}

/**
 * Verify a Cloudflare Access service JWT. Identity claims are returned only
 * after RS256 signature, issuer, audience and time-claim verification.
 *
 * @param {string} token
 * @param {{teamDomain:string,audience:string,fetcher?:typeof fetch,nowSeconds?:number}} options
 */
export async function verifyCloudflareAccessJwt(token, options) {
  if (typeof token !== "string" || token.length < 20 || token.length > 16_384) {
    throw new Error("access_token_invalid");
  }
  const teamDomain = normalizeTeamDomain(options?.teamDomain);
  const audience = options?.audience;
  if (typeof audience !== "string" || audience.length < 8 || audience.length > 256) {
    throw new Error("access_audience_not_configured");
  }

  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("access_token_invalid");
  const header = decodeJsonSegment(parts[0]);
  const claims = decodeJsonSegment(parts[1]);
  if (header?.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length === 0) {
    throw new Error("access_token_algorithm_rejected");
  }

  const issuer = "https://" + teamDomain;
  if (claims?.iss !== issuer) throw new Error("access_issuer_rejected");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(audience)) throw new Error("access_audience_rejected");

  const now = Number.isSafeInteger(options.nowSeconds) ? options.nowSeconds : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(claims.exp) || claims.exp <= now - 30) throw new Error("access_token_expired");
  if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 30)) {
    throw new Error("access_token_not_yet_valid");
  }
  if (typeof claims.sub !== "string" || claims.sub.length === 0
    || typeof claims.email !== "string" || claims.email.trim().length === 0) {
    throw new Error("access_identity_claims_missing");
  }

  const fetcher = options.fetcher ?? fetch;
  const response = await fetcher(issuer + "/cdn-cgi/access/certs", {
    method: "GET",
    headers: { accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) throw new Error("access_jwks_unavailable");
  const jwks = await response.json();
  if (!Array.isArray(jwks?.keys)) throw new Error("access_jwks_invalid");
  const jwk = jwks.keys.find((key) => key?.kid === header.kid);
  if (!jwk || jwk.kty !== "RSA" || (jwk.use && jwk.use !== "sig")
    || (jwk.alg && jwk.alg !== "RS256")) {
    throw new Error("access_signing_key_not_found");
  }

  const publicKey = await crypto.subtle.importKey(
    "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
  );
  const signedBytes = new TextEncoder().encode(parts[0] + "." + parts[1]);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", publicKey, decodeBase64Url(parts[2]), signedBytes,
  );
  if (!valid) throw new Error("access_signature_invalid");

  return Object.freeze({
    subject: claims.sub,
    email: claims.email.trim().toLowerCase(),
    issuer,
    audience,
    expiresAt: claims.exp,
  });
}

export function getCloudflareAccessAssertion(request) {
  const value = request?.headers?.get("Cf-Access-Jwt-Assertion");
  return typeof value === "string" && value.length > 0 ? value : null;
}
