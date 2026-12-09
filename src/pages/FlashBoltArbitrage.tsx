import { useState } from "react";
import { EVM_CHAINS, dailyCheck, failoverRpc, type EvmChainKey } from "@/lib/flashboltEvm";

const CHAINS = Object.keys(EVM_CHAINS) as EvmChainKey[];

export default function FlashBoltArbitrage() {
  const [results, setResults] = useState<Record<string, string>>({});

  const runChecks = async () => {
    const out: Record<string, string> = {};
    for (const c of CHAINS) {
      const rpc = await failoverRpc(c);
      out[c] = rpc ? `RPC ok: ${rpc.label}` : "RPC unavailable";
    }
    setResults(out);
  };

  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-bold">FlashBolt Arbitrage (EVM)</h1>
      <p className="text-sm text-muted-foreground">
        Chain-specific, fail-closed execution. Contract must be deployed and activated per chain.
      </p>
      <button onClick={runChecks} className="px-4 py-2 rounded bg-primary text-primary-foreground">
        Run RPC health checks
      </button>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
        {CHAINS.map((c) => (
          <div key={c} className="border rounded p-3">
            <div className="font-semibold">{EVM_CHAINS[c].name}</div>
            <div className="text-xs text-muted-foreground">chainId {EVM_CHAINS[c].chainId} · {EVM_CHAINS[c].native}</div>
            <div className="text-xs mt-1">lenders: {EVM_CHAINS[c].lenders.join(", ")}</div>
            <div className="text-xs mt-1">{results[c] || "not checked"}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
