import { describe, expect, test } from "bun:test";
import {
  FLASH_ARB_VAULT_MIN_LAMPORTS,
  flashArbGate,
} from "./solana-flash-arb";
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

  test("refuses below vault minimum (0.05 SOL)", () => {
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