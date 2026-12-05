/**
 * Opens one Snapback order as the user and exits (for the solver bot or the web app to pick up).
 *
 *   pnpm open                         # 10 tUSD, Base Sepolia → Unichain Sepolia
 *   pnpm open -- --dir uni-base --amount 25
 */
import { pad, type Chain, type Hex } from "viem";
import { abi, baseSepolia, deployments, publicClient, txUrl, unichainSepolia, userAccount, walletClient } from "./config.js";

const ESCROW = abi("InputSettlerEscrow.sol");
const TOKEN = abi("TestUSD.sol");
const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, f: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : f);
const dir = flag("--dir", "base-uni");
const amount = BigInt(Math.round(Number(flag("--amount", "10")) * 1e6));
const d = deployments();
const [origin, dest] = dir === "uni-base"
  ? [{ chain: unichainSepolia, escrow: d.uni_escrow, oracle: d.uni_oracle, token: d.uni_token }, { chain: baseSepolia, settler: d.base_output_settler, token: d.base_token }]
  : [{ chain: baseSepolia, escrow: d.base_escrow, oracle: d.base_oracle, token: d.base_token }, { chain: unichainSepolia, settler: d.uni_output_settler, token: d.uni_token }];
const id = (a: string) => pad(a as Hex, { size: 32 }).toLowerCase() as Hex;

async function main() {
  const user = userAccount();
  const pc = publicClient(origin.chain as Chain);
  const wc = walletClient(origin.chain as Chain, user);
  const send = async (req: any) => { const h = await wc.writeContract(req); await pc.waitForTransactionReceipt({ hash: h }); return h; };
  await send({ address: origin.token, abi: TOKEN, functionName: "mint", args: [user.address, amount] });
  await send({ address: origin.token, abi: TOKEN, functionName: "approve", args: [origin.escrow, amount] });
  const t = Math.floor(Date.now() / 1000);
  const order = {
    user: user.address, nonce: BigInt(Date.now()), originChainId: BigInt(origin.chain.id), expires: t + 3600, fillDeadline: t + 1800,
    inputOracle: origin.oracle, inputs: [[BigInt(origin.token), amount]],
    outputs: [{ oracle: id(d.reactive), settler: id(dest.settler), chainId: BigInt(dest.chain.id), token: id(dest.token), amount: amount - amount / 1000n, recipient: id(user.address), callbackData: "0x", context: "0x" }],
  };
  const h = await send({ address: origin.escrow, abi: ESCROW, functionName: "open", args: [order] });
  const orderId = await pc.readContract({ address: origin.escrow, abi: ESCROW, functionName: "orderIdentifier", args: [order] });
  console.log(`opened ${orderId}  ${txUrl(origin.chain.id, h)}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
