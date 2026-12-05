import { createPublicClient, defineChain, http, type Address, type Chain, type PublicClient } from "viem";
import { baseSepolia as baseSepoliaDef, unichainSepolia as unichainSepoliaDef } from "viem/chains";
import { DEPLOYMENTS } from "@/generated/deployments";

export type NetworkName = "local" | "testnet";
export type ChainKey = "base" | "uni";
export type Direction = "base-uni" | "uni-base";

export const LASNA_ID = 5318007;
export const BASE_ID = baseSepoliaDef.id; // 84532
export const UNI_ID = unichainSepoliaDef.id; // 1301

const RPC: Record<NetworkName, Record<number, string>> = {
  local: { [LASNA_ID]: "http://127.0.0.1:18545", [BASE_ID]: "http://127.0.0.1:18546", [UNI_ID]: "http://127.0.0.1:18547" },
  testnet: {
    [LASNA_ID]: process.env.NEXT_PUBLIC_LASNA_RPC || "https://lasna-rpc.rnk.dev/",
    [BASE_ID]: process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC || "https://sepolia.base.org",
    [UNI_ID]: process.env.NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC || "https://sepolia.unichain.org",
  },
};

const EXPLORER: Record<number, { name: string; url: string }> = {
  [BASE_ID]: { name: "Basescan", url: "https://sepolia.basescan.org" },
  [UNI_ID]: { name: "Uniscan", url: "https://sepolia.uniscan.xyz" },
  [LASNA_ID]: { name: "Reactscan", url: "https://lasna.reactscan.net" },
};

export const CHAIN_NAME: Record<number, string> = { [BASE_ID]: "Base Sepolia", [UNI_ID]: "Unichain Sepolia", [LASNA_ID]: "Reactive Lasna" };
export const CHAIN_SHORT: Record<number, string> = { [BASE_ID]: "Base", [UNI_ID]: "Unichain", [LASNA_ID]: "Lasna" };

/** Official faucet pages a visitor can use for gas on the testnets. */
export const FAUCETS: Record<number, string> = {
  [BASE_ID]: "https://docs.base.org/base-chain/tools/network-faucets",
  [UNI_ID]: "https://docs.unichain.org/docs/tools/faucets",
};

function chainFor(name: NetworkName, id: number): Chain {
  const rpc = { default: { http: [RPC[name][id]] } };
  if (id === LASNA_ID) {
    return defineChain({
      id, name: "Reactive Lasna", nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 }, rpcUrls: rpc,
      blockExplorers: { default: EXPLORER[id] },
    });
  }
  const def = id === BASE_ID ? baseSepoliaDef : unichainSepoliaDef;
  // Local anvils have no Multicall3, so reads must not try to batch through it.
  return name === "local" ? defineChain({ ...def, rpcUrls: rpc, blockExplorers: undefined, contracts: undefined, testnet: true }) : defineChain({ ...def, rpcUrls: rpc });
}

/** One origin/destination chain with Snapback's contracts on it (each chain plays both roles). */
export type Side = {
  key: ChainKey; chain: Chain; escrow: Address; oracle: Address; vault: Address; token: Address; outputSettler: Address;
};

export type Network = {
  name: NetworkName;
  d: Record<string, Address>;
  reactive: Address;
  lasna: Chain;
  sides: [Side, Side];
  side: (chainId: number) => Side;
  client: (chainId: number) => PublicClient;
  txUrl: (chainId: number, hash: string) => string | undefined;
  addressUrl: (chainId: number, address: string) => string | undefined;
  /** getLogs block span per request (public RPCs cap it). */
  chunk: bigint;
  pollMs: number;
};

const cache = new Map<NetworkName, Network>();

export function availableNetworks(): NetworkName[] {
  return (["testnet", "local"] as const).filter((n) => DEPLOYMENTS[n]?.reactive);
}

export function network(name: NetworkName): Network | undefined {
  const d = DEPLOYMENTS[name];
  if (!d?.reactive) return undefined;
  if (cache.has(name)) return cache.get(name);
  const clients = new Map<number, PublicClient>();
  const chains: Record<number, Chain> = { [LASNA_ID]: chainFor(name, LASNA_ID), [BASE_ID]: chainFor(name, BASE_ID), [UNI_ID]: chainFor(name, UNI_ID) };
  const client = (id: number) => {
    if (!clients.has(id)) clients.set(id, createPublicClient({ chain: chains[id], transport: http(RPC[name][id], { batch: { wait: 16 } }) }) as PublicClient);
    return clients.get(id)!;
  };
  const local = name === "local";
  const sides: [Side, Side] = [
    { key: "base", chain: chains[BASE_ID], escrow: d.base_escrow, oracle: d.base_oracle, vault: d.base_vault, token: d.base_token, outputSettler: d.base_output_settler },
    { key: "uni", chain: chains[UNI_ID], escrow: d.uni_escrow, oracle: d.uni_oracle, vault: d.uni_vault, token: d.uni_token, outputSettler: d.uni_output_settler },
  ];
  const net: Network = {
    name, d, reactive: d.reactive, lasna: chains[LASNA_ID], sides, client,
    side: (id) => (id === BASE_ID ? sides[0] : sides[1]),
    txUrl: (c, h) => (local ? undefined : `${EXPLORER[c].url}/tx/${h}`),
    addressUrl: (c, a) => (local ? undefined : `${EXPLORER[c].url}/address/${a}`),
    chunk: local ? 100_000n : 5_000n,
    pollMs: local ? 1_500 : 4_000,
  };
  cache.set(name, net);
  return net;
}

/** Origin and destination sides for a direction. */
export function route(net: Network, dir: Direction): { origin: Side; dest: Side } {
  return dir === "base-uni" ? { origin: net.sides[0], dest: net.sides[1] } : { origin: net.sides[1], dest: net.sides[0] };
}

/** Median solver repayment latency on production mainnets (arXiv 2602.17805), seconds. */
export const BASELINES = [
  { name: "deBridge", seconds: 989 },
  { name: "Mayan", seconds: 1281 },
  { name: "Across", seconds: 7200 },
] as const;
