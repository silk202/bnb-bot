import { describe, expect, test } from "bun:test";
import { computeKoraHmac, verifyKoraWebhookSignature } from "./koraWebhook";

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
