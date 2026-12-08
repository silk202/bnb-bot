// Kora Pay webhook signature verification + payload parsing (pure, Web-Crypto based).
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

// ── Hardened payload parsing ────────────────────────────────────────────────

export const KORA_REFERENCE_RE = /^FB-KORA-[A-Z0-9-]+$/;
export const KORA_WEBHOOK_MAX_BYTES = 64 * 1024;

export interface KoraWebhookData {
  reference: string;
  amount?: number;
  fee?: number;
  status?: string;
}

export type KoraWebhookParse =
  | { ok: true; event: string; data: KoraWebhookData }
  | { ok: false; error: string };

export function parseKoraWebhookPayload(raw: string): KoraWebhookParse {
  if (typeof raw !== "string") return { ok: false, error: "invalid body" };
  if (raw.length === 0) return { ok: false, error: "empty body" };
  if (raw.length > KORA_WEBHOOK_MAX_BYTES) return { ok: false, error: "payload too large" };

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { ok: false, error: "invalid json" };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "invalid payload" };
  }
  const p = payload as Record<string, unknown>;

  const event = p.event;
  if (typeof event !== "string" || event.trim().length === 0) {
    return { ok: false, error: "missing event" };
  }
  if (event.length > 64) return { ok: false, error: "event too long" };

  const data = p.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, error: "missing data object" };
  }
  const d = data as Record<string, unknown>;

  const reference = d.reference;
  if (typeof reference !== "string" || !KORA_REFERENCE_RE.test(reference)) {
    return { ok: false, error: "missing/invalid reference" };
  }

  const amount = d.amount;
  if (amount !== undefined) {
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
      return { ok: false, error: "invalid amount" };
    }
  }
  const fee = d.fee;
  if (fee !== undefined) {
    if (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0) {
      return { ok: false, error: "invalid fee" };
    }
  }
  const status = d.status;
  if (status !== undefined && typeof status !== "string") {
    return { ok: false, error: "invalid status" };
  }
  if (typeof status === "string" && status.length > 64) {
    return { ok: false, error: "status too long" };
  }

  return {
    ok: true,
    event: event.trim(),
    data: {
      reference,
      amount: amount as number | undefined,
      fee: fee as number | undefined,
      status: status as string | undefined,
    },
  };
}