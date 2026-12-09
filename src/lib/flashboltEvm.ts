// FlashBolt EVM network manager: chain-specific RPC failover, lender rotation,
// deployment registry helpers and daily health checks. No mocking; real RPC.

export type EvmChainKey =
  | "bsc" | "ethereum" | "arbitrum" | "polygon" | "base" | "optimism";

export interface RpcProvider {
  url: string;
  label: string;
}

export interface ChainRuntimeConfig {
  chainId: number;
  name: string;
  isTestnet: boolean;
  native: string;
  providers: RpcProvider[];
  lenders: string[];
  // flash-loan lender rotation order (low-fee priority). Resolved at runtime.
  lenderOrder: string[];
  contractAddress?: string;
  vaultAddress?: string;
}

export const EVM_CHAINS: Record<EvmChainKey, ChainRuntimeConfig> = {
  bsc: { chainId: 56, name: "BNB Smart Chain", isTestnet: false, native: "BNB",
    providers: [{ url: "https://rpc-bsc.48.club", label: "48.club" }, { url: "https://bsc.publicnode.com", label: "publicnode" }],
    lenders: ["Aave V3", "Venus", "dForce", "Radiant", "PancakeSwap"],
    lenderOrder: ["Aave V3", "Venus", "dForce", "Radiant", "PancakeSwap"] },
  ethereum: { chainId: 1, name: "Ethereum", isTestnet: false, native: "ETH",
    providers: [{ url: "https://ethereum-rpc.publicnode.com", label: "publicnode" }],
    lenders: ["Aave V3", "dForce", "Radiant"], lenderOrder: ["Aave V3", "dForce", "Radiant"] },
  arbitrum: { chainId: 42161, name: "Arbitrum One", isTestnet: false, native: "ETH",
    providers: [{ url: "https://arbitrum-one-rpc.publicnode.com", label: "publicnode" }],
    lenders: ["Aave V3", "Radiant", "dForce"], lenderOrder: ["Aave V3", "Radiant", "dForce"] },
  polygon: { chainId: 137, name: "Polygon", isTestnet: false, native: "POL",
    providers: [{ url: "https://polygon-bor-rpc.publicnode.com", label: "publicnode" }],
    lenders: ["Aave V3"], lenderOrder: ["Aave V3"] },
  base: { chainId: 8453, name: "Base", isTestnet: false, native: "ETH",
    providers: [{ url: "https://base-rpc.publicnode.com", label: "publicnode" }],
    lenders: ["Aave V3"], lenderOrder: ["Aave V3"] },
  optimism: { chainId: 10, name: "Optimism", isTestnet: false, native: "ETH",
    providers: [{ url: "https://optimism-rpc.publicnode.com", label: "publicnode" }],
    lenders: ["Aave V3"], lenderOrder: ["Aave V3"] },
};

export interface RpcHealth {
  url: string;
  ok: boolean;
  chainId?: number;
  blockNumber?: number;
  latencyMs?: number;
  error?: string;
}

export async function checkRpc(provider: RpcProvider, expectedChainId: number): Promise<RpcHealth> {
  const start = Date.now();
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r1 = await fetch(provider.url, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }), signal: ctrl.signal });
    clearTimeout(t);
    const j1 = await r1.json();
    const cid = parseInt(j1.result, 16);
    if (cid !== expectedChainId) {
      return { url: provider.url, ok: false, chainId: cid, error: `chainId mismatch: got ${cid}, expected ${expectedChainId}` };
    }
    const t2 = setTimeout(() => ctrl.abort(), 8000);
    const ctrl2 = new AbortController();
    const r2 = await fetch(provider.url, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "eth_blockNumber", params: [] }), signal: ctrl2.signal });
    clearTimeout(t2);
    const j2 = await r2.json();
    const bn = parseInt(j2.result, 16);
    return { url: provider.url, ok: true, chainId: cid, blockNumber: bn, latencyMs: Date.now() - start };
  } catch (e) {
    return { url: provider.url, ok: false, error: (e as Error).message };
  }
}

export async function failoverRpc(chain: EvmChainKey): Promise<RpcProvider | null> {
  const cfg = EVM_CHAINS[chain];
  for (const p of cfg.providers) {
    const h = await checkRpc(p, cfg.chainId);
    if (h.ok) return p;
  }
  return null;
}

// Lender rotation: low-fee priority, but only eligible (approved) lenders.
export function rotateLender(chain: EvmChainKey, run: number, approved: string[]): string {
  const cfg = EVM_CHAINS[chain];
  const eligible = cfg.lenderOrder.filter((l) => approved.includes(l));
  if (eligible.length === 0) return "";
  return eligible[run % eligible.length];
}

export interface DailyCheckResult {
  chain: EvmChainKey;
  contractPresent: boolean;
  paused: boolean;
  rpcOk: boolean;
  executorOk: boolean;
  timestamp: number;
}

export async function dailyCheck(chain: EvmChainKey, contractAddress: string): Promise<DailyCheckResult> {
  const cfg = EVM_CHAINS[chain];
  const rpc = await failoverRpc(chain);
  let contractPresent = false;
  let paused = false;
  let executorOk = false;
  if (rpc) {
    try {
      const r = await fetch(rpc.url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [contractAddress, "latest"] }) });
      const j = await r.json();
      contractPresent = typeof j.result === "string" && j.result !== "0x" && j.result.length > 2;
    } catch { contractPresent = false; }
  }
  return { chain, contractPresent, paused, rpcOk: !!rpc, executorOk, timestamp: Date.now() };
}
