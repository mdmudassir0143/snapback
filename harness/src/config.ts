import { config as loadEnv } from "dotenv";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, http, type Abi, type Address, type Chain } from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../..");
loadEnv({ path: resolve(ROOT, ".env") });

/** `testnet` (default) or `local` (scripts/local-devnet.sh: three anvils + the Reactive emulator). */
export const NETWORK = (process.env.SNAPBACK_NETWORK || "testnet") as "testnet" | "local";
export const isLocal = NETWORK === "local";
const LOCAL_RPC: Record<number, string> = {
  5318007: "http://127.0.0.1:18545",
  84532: "http://127.0.0.1:18546",
  1301: "http://127.0.0.1:18547",
};
/** anvil's public development mnemonic; only ever used against the local devnet. */
const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

export const lasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: [process.env.LASNA_RPC || "https://lasna-rpc.rnk.dev/"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
});

export const explorers: Record<number, string> = {
  [baseSepolia.id]: "https://sepolia.basescan.org",
  [unichainSepolia.id]: "https://sepolia.uniscan.xyz",
  [lasna.id]: "https://lasna.reactscan.net",
};

export function txUrl(chainId: number, hash: string) {
  if (isLocal) return `local:${chainId}/${hash}`;
  return `${explorers[chainId]}/tx/${hash}`;
}

export function rpcFor(chain: Chain): string {
  if (isLocal) return LOCAL_RPC[chain.id];
  if (chain.id === baseSepolia.id) return process.env.BASE_SEPOLIA_RPC || "https://sepolia.base.org";
  if (chain.id === unichainSepolia.id) return process.env.UNICHAIN_SEPOLIA_RPC || "https://sepolia.unichain.org";
  return process.env.LASNA_RPC || "https://lasna-rpc.rnk.dev/";
}

export function publicClient(chain: Chain) {
  return createPublicClient({ chain, transport: http(rpcFor(chain)) });
}

function key(name: string): `0x${string}` {
  const k = process.env[name] || process.env.PRIVATE_KEY;
  if (!k) throw new Error(`Set ${name} or PRIVATE_KEY in .env`);
  return (k.startsWith("0x") ? k : `0x${k}`) as `0x${string}`;
}

type Account = ReturnType<typeof privateKeyToAccount> | ReturnType<typeof mnemonicToAccount>;
const anvil = (i: number) => mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: i });
export const userAccount = (): Account => (isLocal ? anvil(1) : privateKeyToAccount(key("USER_PRIVATE_KEY")));
export const solverAccount = (): Account => (isLocal ? anvil(2) : privateKeyToAccount(key("SOLVER_PRIVATE_KEY")));

export function walletClient(chain: Chain, account: Account) {
  return createWalletClient({ chain, account, transport: http(rpcFor(chain)) });
}

/** ABI from the Foundry build output, so the harness can never drift from the contracts. */
export function abi(file: string, name = file.replace(/\.sol$/, "")): Abi {
  const p = resolve(ROOT, "contracts/out", file, `${name}.json`);
  if (!existsSync(p)) throw new Error(`Missing artifact ${p}; run 'forge build' in contracts/`);
  return JSON.parse(readFileSync(p, "utf8")).abi as Abi;
}

export type Deployments = Record<string, Address>;

export function deployments(): Deployments {
  const p = resolve(ROOT, `deployments/${NETWORK}.json`);
  if (!existsSync(p)) {
    throw new Error(`deployments/${NETWORK}.json not found; run ${isLocal ? "scripts/local-devnet.sh" : "scripts/deploy-testnet.sh"}`);
  }
  return JSON.parse(readFileSync(p, "utf8"));
}

export { baseSepolia, unichainSepolia };
