const encoder = new TextEncoder();

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

/**
 * Compare fixed-size SHA-256 digests without an early-exit byte comparison.
 * JavaScript runtimes do not guarantee formally constant-time execution.
 */
export async function timingSafeEqualDigest(left, right) {
  if (typeof left !== "string" || left.length === 0
    || typeof right !== "string" || right.length === 0) return false;

  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a[index] ^ b[index];
  }
  return difference === 0;
}
