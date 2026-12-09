import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris",
    },
  },
  networks: {
    bsc: { url: process.env.BSC_RPC_URL || "https://bsc-dataseed.binance.org", chainId: 56 },
    bscTestnet: { url: process.env.BSC_TESTNET_RPC_URL || "https://data-seed-prebsc-1-s1.binance.org:8545", chainId: 97 },
    mainnet: { url: process.env.ETH_RPC_URL || "https://eth.llamarpc.com", chainId: 1 },
    sepolia: { url: process.env.SEPOLIA_RPC_URL || "https://rpc.sepolia.org", chainId: 11155111 },
    arbitrum: { url: process.env.ARB_RPC_URL || "https://arb1.arbitrum.io/rpc", chainId: 42161 },
    arbitrumSepolia: { url: process.env.ARB_SEPOLIA_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc", chainId: 421614 },
    polygon: { url: process.env.POLYGON_RPC_URL || "https://polygon-rpc.com", chainId: 137 },
    polygonAmoy: { url: process.env.POLYGON_AMOY_RPC_URL || "https://rpc-amoy.polygon.technology", chainId: 80002 },
    base: { url: process.env.BASE_RPC_URL || "https://mainnet.base.org", chainId: 8453 },
    baseSepolia: { url: process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org", chainId: 84532 },
    optimism: { url: process.env.OP_RPC_URL || "https://mainnet.optimism.io", chainId: 10 },
    optimismSepolia: { url: process.env.OP_SEPOLIA_RPC_URL || "https://sepolia.optimism.io", chainId: 11155420 },
  },
  etherscan: {
    apiKey: process.env.ETHERSCAN_API_KEY,
  },
};

export default config;
