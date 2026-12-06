import { describe, expect, test } from "bun:test";
import { fetchLenderAccounts, lenderHasAccountFetcher, isValidBase58Pubkey } from "./solana-lender-accounts";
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

  // Wiring: when accounts ARE configured, the fetcher must pass the config gate
  // (no longer "accounts-not-configured") and proceed to real I/O. With a mock
  // connection returning null it fails honestly downstream — never fabricates.
  test("MarginFi with configured accounts passes the config gate", async () => {
    const conn = { getAccountInfo: async () => null };
    const signer = new PublicKey("11111111111111111111111111111112");
    const mint = new PublicKey("So11111111111111111111111111111111111111112");
    const marginfiAccount = new PublicKey("11111111111111111111111111111112");
    const marginfiGroup = new PublicKey("11111111111111111111111111111113");
    const r = await fetchLenderAccounts({
      lender: "MarginFi",
      connection: conn,
      signer,
      mint,
      marginfiAccount,
      marginfiGroup,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).not.toBe("accounts-not-configured");
  });

  test("Solend with configured accounts passes the config gate", async () => {
    const conn = { getAccountInfo: async () => null };
    const signer = new PublicKey("11111111111111111111111111111112");
    const mint = new PublicKey("So11111111111111111111111111111111111111112");
    const r = await fetchLenderAccounts({
      lender: "Solend",
      connection: conn,
      signer,
      mint,
      solendReserve: new PublicKey("11111111111111111111111111111112"),
      solendLendingMarket: new PublicKey("11111111111111111111111111111113"),
      solendUserTokenAccount: new PublicKey("11111111111111111111111111111114"),
      solendReserveLiquiditySupply: new PublicKey("11111111111111111111111111111115"),
      solendFeeReceiver: new PublicKey("11111111111111111111111111111116"),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).not.toBe("accounts-not-configured");
  });

  describe("isValidBase58Pubkey", () => {
    test("accepts valid base58 pubkey", () => {
      expect(isValidBase58Pubkey("11111111111111111111111111111112")).toBe(true);
      expect(isValidBase58Pubkey("So11111111111111111111111111111111111111112")).toBe(true);
    });
    test("rejects empty? no — empty means not-configured, allowed", () => {
      expect(isValidBase58Pubkey("")).toBe(true);
      expect(isValidBase58Pubkey("   ")).toBe(true);
    });
    test("rejects malformed", () => {
      expect(isValidBase58Pubkey("not-a-pubkey")).toBe(false);
      expect(isValidBase58Pubkey("0OIl")).toBe(false);
      expect(isValidBase58Pubkey("zzzz")).toBe(false);
    });
  });
});