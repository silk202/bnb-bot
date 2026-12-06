import { describe, expect, test } from "bun:test";
import { fetchLenderAccounts, lenderHasAccountFetcher } from "./solana-lender-accounts";
import { PublicKey } from "@solana/web3.js";

describe("lender accounts", () => {
  test("lenderHasAccountFetcher covers all three", () => {
    expect(lenderHasAccountFetcher("Jupiter Lend")).toBe(true);
    expect(lenderHasAccountFetcher("MarginFi")).toBe(true);
    expect(lenderHasAccountFetcher("Solend")).toBe(true);
    expect(lenderHasAccountFetcher("Nope")).toBe(false);
  });

  test("unsupported lender returns unsupported-lender", async () => {
    const conn = { getAccountInfo: async () => null };
    const signer = new PublicKey("11111111111111111111111111111112");
    const mint = new PublicKey("So11111111111111111111111111111111111111112");
    const r = await fetchLenderAccounts({ lender: "Nope", connection: conn, signer, mint });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("unsupported-lender");
  });

  test("MarginFi without account config returns accounts-not-configured", async () => {
    const conn = { getAccountInfo: async () => null };
    const signer = new PublicKey("11111111111111111111111111111112");
    const mint = new PublicKey("So11111111111111111111111111111111111111112");
    const r = await fetchLenderAccounts({ lender: "MarginFi", connection: conn, signer, mint });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("accounts-not-configured");
  });

  test("Solend without account config returns accounts-not-configured", async () => {
    const conn = { getAccountInfo: async () => null };
    const signer = new PublicKey("11111111111111111111111111111112");
    const mint = new PublicKey("So11111111111111111111111111111111111111112");
    const r = await fetchLenderAccounts({ lender: "Solend", connection: conn, signer, mint });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("accounts-not-configured");
  });
});