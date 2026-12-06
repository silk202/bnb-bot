import { describe, expect, test } from "bun:test";
import {
  FLASH_ARB_VAULT_MIN_LAMPORTS,
  flashArbGate,
  buildFlashArbInstruction,
  buildFlashArbLiveBracket,
  wireLenderBuilder,
  FLASH_ARB_PROGRAM_ID_PIN,
} from "./solana-flash-arb";
import { PublicKey } from "@solana/web3.js";
import { FLASHBOLT_PROGRAM_ID } from "./solana-execution-plan";
import { SOL_PROGRAM_ID_PIN } from "./sol-rail-gate";

const RAIL = {
  rail: "solcontract" as const,
  cluster: "mainnet" as const,
  programId: SOL_PROGRAM_ID_PIN,
  authorized: true,
  auditApproved: true,
};

describe("flashArbGate", () => {
  test("refuses when rail settings are missing", () => {
    const r = flashArbGate({
      railSettings: null,
      engine: "solcontract",
      cluster: "mainnet",
      loanLamports: 100_000_000,
      quotedNetLamports: 1_000_000,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("rail-unverified");
  });

  test("refuses below vault minimum (1 SOL)", () => {
    const r = flashArbGate({
      railSettings: RAIL,
      engine: "solcontract",
      cluster: "mainnet",
      loanLamports: 10_000_000, // 0.01 SOL
      quotedNetLamports: 1_000_000,
      expectedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
      observedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("below-vault-min");
  });

  test("refuses when engine is jupiter (rail mismatch)", () => {
    const r = flashArbGate({
      railSettings: RAIL,
      engine: "jupiter",
      cluster: "mainnet",
      loanLamports: 100_000_000,
      quotedNetLamports: 1_000_000,
      expectedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
      observedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
    });
    expect(r.ok).toBe(false);
  });

  test("refuses on cluster mismatch", () => {
    const r = flashArbGate({
      railSettings: RAIL,
      engine: "solcontract",
      cluster: "mainnet",
      loanLamports: 100_000_000,
      quotedNetLamports: 1_000_000,
      expectedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
      observedGenesis: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("cluster-mismatch");
  });

  test("passes when all gates clear", () => {
    const r = flashArbGate({
      railSettings: RAIL,
      engine: "solcontract",
      cluster: "mainnet",
      loanLamports: 1_000_000_000,
      quotedNetLamports: 5_000_000,
      minProfitPct: 0,
      expectedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
      observedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.loanLamports).toBe(1_000_000_000);
  });

  test("vault min is 1 SOL", () => {
    expect(FLASH_ARB_VAULT_MIN_LAMPORTS).toBe(1_000_000_000);
  });
});

describe("flash_arb instruction builder", () => {
  test("discriminator matches IDL", () => {
    const ix = buildFlashArbInstruction(
      new PublicKey("11111111111111111111111111111111"),
      new PublicKey("11111111111111111111111111111112"),
    );
    expect(Array.from(ix.data)).toEqual([72, 150, 114, 218, 69, 25, 122, 9]);
  });

  test("program id matches FLASHBOLT_PROGRAM_ID", () => {
    const ix = buildFlashArbInstruction(
      new PublicKey("11111111111111111111111111111111"),
      new PublicKey("11111111111111111111111111111112"),
    );
    expect(ix.programId.toBase58()).toBe(FLASHBOLT_PROGRAM_ID);
  });

  test("has 2 accounts: config (writable) + executor (signer)", () => {
    const ix = buildFlashArbInstruction(
      new PublicKey("11111111111111111111111111111111"),
      new PublicKey("11111111111111111111111111111112"),
    );
    expect(ix.keys.length).toBe(2);
    expect(ix.keys[0].isWritable).toBe(true);
    expect(ix.keys[0].isSigner).toBe(false);
    expect(ix.keys[1].isSigner).toBe(true);
    expect(ix.keys[1].isWritable).toBe(false);
  });

  test("buildFlashArbLiveBracket refuses on gate failure", async () => {
    const r = await buildFlashArbLiveBracket({
      gate: {
        railSettings: null,
        engine: "solcontract",
        cluster: "mainnet",
        loanLamports: 1_000_000_000,
        quotedNetLamports: 5_000_000,
      },
      lender: "Jupiter Lend",
      borrowAmount: 1_000_000_000n,
      repayAmount: 1_000_000_000n,
      feeAmount: 0n,
      config: new PublicKey("11111111111111111111111111111111"),
      executor: new PublicKey("11111111111111111111111111111112"),
    });
    expect(r.ok).toBe(false);
  });

  test("buildFlashArbLiveBracket reports missing accounts when gate passes", async () => {
    const RAIL = {
      rail: "solcontract" as const,
      cluster: "mainnet" as const,
      programId: SOL_PROGRAM_ID_PIN,
      authorized: true,
      auditApproved: true,
    };
    const r = await buildFlashArbLiveBracket({
      gate: {
        railSettings: RAIL,
        engine: "solcontract",
        cluster: "mainnet",
        loanLamports: 1_000_000_000,
        quotedNetLamports: 5_000_000,
        minProfitPct: 0,
        expectedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
        observedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
      },
      lender: "Jupiter Lend",
      borrowAmount: 1_000_000_000n,
      repayAmount: 1_000_000_000n,
      feeAmount: 0n,
      config: new PublicKey("11111111111111111111111111111111"),
      executor: new PublicKey("11111111111111111111111111111112"),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("missing-accounts");
  });

  test("wireLenderBuilder is an alias for buildBracketForLender", () => {
    const r1 = wireLenderBuilder({
      lender: "Nope",
      borrowAmount: 1n,
      repayAmount: 1n,
      feeAmount: 0n,
      customInstructions: [],
    });
    expect(r1.ok).toBe(false);
  });
});