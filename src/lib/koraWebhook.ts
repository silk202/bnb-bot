// Kora Pay webhook signature verification (pure, Web-Crypto based).
//
// Kora signs the raw `data` object with HMAC-SHA256(secret, JSON.stringify(data))
// and sends the hex digest in the `x-korapay-signature` header. Verification
// must use the exact serialized form Kora sent (re-stringified data object),
// never the outer payload.

export async function computeKoraHmac(secret: string, raw: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(raw));
  return Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyKoraWebhookSignature(
  secret: string | undefined,
  raw: string,
  signature: string | undefined,
): Promise<boolean> {
  if (!secret || !signature || !raw) return false;
  const expected = await computeKoraHmac(secret, raw);
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}