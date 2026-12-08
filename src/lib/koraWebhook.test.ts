import { describe, expect, test } from "bun:test";
import { computeKoraHmac, parseKoraWebhookPayload, verifyKoraWebhookSignature } from "./koraWebhook";

const SECRET = "sk_test_secret_123";

describe("koraWebhook", () => {
  test("computeKoraHmac returns a 64-char hex digest", async () => {
    const mac = await computeKoraHmac(SECRET, JSON.stringify({ amount: 100, reference: "FB-KORA-1" }));
    expect(mac).toMatch(/^[0-9a-f]{64}$/);
  });

  test("verify returns true for a valid signature", async () => {
    const data = { amount: 5000, reference: "FB-KORA-ABC", status: "success" };
    const raw = JSON.stringify(data);
    const sig = await computeKoraHmac(SECRET, raw);
    expect(await verifyKoraWebhookSignature(SECRET, raw, sig)).toBe(true);
  });

  test("verify returns false for a tampered payload", async () => {
    const data = { amount: 5000, reference: "FB-KORA-ABC", status: "success" };
    const raw = JSON.stringify(data);
    const sig = await computeKoraHmac(SECRET, raw);
    const tampered = JSON.stringify({ ...data, amount: 9999 });
    expect(await verifyKoraWebhookSignature(SECRET, tampered, sig)).toBe(false);
  });

  test("verify returns false for a wrong secret", async () => {
    const data = { amount: 100, reference: "FB-KORA-X" };
    const raw = JSON.stringify(data);
    const sig = await computeKoraHmac(SECRET, raw);
    expect(await verifyKoraWebhookSignature("wrong-secret", raw, sig)).toBe(false);
  });

  test("verify returns false for missing inputs", async () => {
    expect(await verifyKoraWebhookSignature(undefined, "raw", "sig")).toBe(false);
    expect(await verifyKoraWebhookSignature(SECRET, "", "sig")).toBe(false);
    expect(await verifyKoraWebhookSignature(SECRET, "raw", undefined)).toBe(false);
  });

  test("verify is timing-safe (length mismatch rejected)", async () => {
    const data = { amount: 1 };
    const raw = JSON.stringify(data);
    const sig = await computeKoraHmac(SECRET, raw);
    expect(await verifyKoraWebhookSignature(SECRET, raw, sig.slice(0, 32))).toBe(false);
  });
});

describe("parseKoraWebhookPayload", () => {
  test("parses a valid payload", () => {
    const raw = JSON.stringify({
      event: "charge.success",
      data: { reference: "FB-KORA-ABC", amount: 5000, fee: 50, status: "success" },
    });
    const r = parseKoraWebhookPayload(raw);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.event).toBe("charge.success");
      expect(r.data.reference).toBe("FB-KORA-ABC");
      expect(r.data.amount).toBe(5000);
      expect(r.data.fee).toBe(50);
      expect(r.data.status).toBe("success");
    }
  });

  test("rejects empty body", () => {
    expect(parseKoraWebhookPayload("").ok).toBe(false);
  });

  test("rejects invalid json", () => {
    expect(parseKoraWebhookPayload("{not json").ok).toBe(false);
  });

  test("rejects non-object payload", () => {
    expect(parseKoraWebhookPayload("42").ok).toBe(false);
    expect(parseKoraWebhookPayload("[]").ok).toBe(false);
    expect(parseKoraWebhookPayload("null").ok).toBe(false);
  });

  test("rejects missing event", () => {
    const raw = JSON.stringify({ data: { reference: "FB-KORA-ABC" } });
    const r = parseKoraWebhookPayload(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("missing event");
  });

  test("rejects missing data object", () => {
    const raw = JSON.stringify({ event: "charge.success" });
    const r = parseKoraWebhookPayload(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("missing data object");
  });

  test("rejects invalid reference", () => {
    const raw = JSON.stringify({ event: "charge.success", data: { reference: "bad-ref" } });
    const r = parseKoraWebhookPayload(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("missing/invalid reference");
  });

  test("rejects invalid amount", () => {
    const raw = JSON.stringify({ event: "x", data: { reference: "FB-KORA-ABC", amount: -5 } });
    const r = parseKoraWebhookPayload(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("invalid amount");
  });

  test("rejects non-finite amount", () => {
    const raw = JSON.stringify({ event: "x", data: { reference: "FB-KORA-ABC", amount: Infinity } });
    // Infinity serializes to null in JSON
    const r = parseKoraWebhookPayload(raw);
    expect(r.ok).toBe(false);
  });

  test("rejects invalid fee", () => {
    const raw = JSON.stringify({ event: "x", data: { reference: "FB-KORA-ABC", fee: "nope" } });
    const r = parseKoraWebhookPayload(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("invalid fee");
  });

  test("rejects oversized payload", () => {
    const big = "x".repeat(64 * 1024 + 1);
    expect(parseKoraWebhookPayload(big).ok).toBe(false);
  });

  test("accepts optional fields absent", () => {
    const raw = JSON.stringify({ event: "charge.failed", data: { reference: "FB-KORA-XYZ" } });
    const r = parseKoraWebhookPayload(raw);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.amount).toBeUndefined();
      expect(r.data.fee).toBeUndefined();
      expect(r.data.status).toBeUndefined();
    }
  });
});
