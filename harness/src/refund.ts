/**
 * Auto-refund demo: open an order with a short expiry, never fill it, and wait for Snapback to refund the user.
 *
 *   pnpm refund                     # Base Sepolia origin
 *   pnpm refund -- --dir uni-base   # Unichain Sepolia origin
 *
 * Expected delay after expiry: refundGrace (30 s) + up to one bucket (60 s) + up to one Cron100 interval (~2 min).
 */
import { pad, type Address, type Chain, type Hex } from "viem";
import {
  abi, baseSepolia, deployments, lasna, publicClient, txUrl, unichainSepolia, userAccount, walletClient,
} from "./config.js";

const ESCROW = abi("InputSettlerEscrow.sol");
const ORACLE = abi("SnapbackOracle.sol");
const REACTIVE = abi("SnapbackReactive.sol");
const TOKEN = abi("TestUSD.sol");

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args.includes("--dir") ? args[args.indexOf("--dir") + 1] : "base-uni";
const d = deployments();
const r = dir === "uni-base"
  ? { origin: unichainSepolia, dest: baseSepolia, escrow: d.uni_escrow, oracle: d.uni_oracle, token: d.uni_token,
      settler: d.base_output_settler, outToken: d.base_token }
  : { origin: baseSepolia, dest: unichainSepolia, escrow: d.base_escrow, oracle: d.base_oracle, token: d.base_token,
      settler: d.uni_output_settler, outToken: d.uni_token };

const id = (a: Address) => pad(a, { size: 32 }).toLowerCase() as Hex;
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const AMOUNT = 5_000_000n; // 5 tUSD

async function main() {
  const pc = publicClient(r.origin as Chain);
  const lasnaPc = publicClient(lasna);
  const user = userAccount();
  const wc = walletClient(r.origin as Chain, user);

  const write = async (req: any) => {
    const hash = await wc.writeContract(req);
    const rc = await pc.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`reverted ${hash}`);
    return hash;
  };

  await write({ address: r.token, abi: TOKEN, functionName: "mint", args: [user.address, AMOUNT] });
  await write({ address: r.token, abi: TOKEN, functionName: "approve", args: [r.escrow, AMOUNT] });

  const t = Math.floor(Date.now() / 1000);
  const order = {
    user: user.address,
    nonce: BigInt(Date.now()),
    originChainId: BigInt(r.origin.id),
    expires: t + 90,
    fillDeadline: t + 60,
    inputOracle: r.oracle,
    inputs: [[BigInt(r.token), AMOUNT]],
    outputs: [{
      oracle: id(d.reactive), settler: id(r.settler), chainId: BigInt(r.dest.id), token: id(r.outToken),
      amount: AMOUNT - AMOUNT / 1000n, recipient: id(user.address), callbackData: "0x", context: "0x",
    }],
  };

  const [fromBlock, lasnaFrom] = await Promise.all([pc.getBlockNumber(), lasnaPc.getBlockNumber()]);
  const before = (await pc.readContract({ address: r.token, abi: TOKEN, functionName: "balanceOf", args: [user.address] })) as bigint;
  const openHash = await write({ address: r.escrow, abi: ESCROW, functionName: "open", args: [order] });
  const orderId = (await pc.readContract({ address: r.escrow, abi: ESCROW, functionName: "orderIdentifier", args: [order] })) as Hex;
  console.log(`order ${orderId} (expires in 90 s, nobody will fill it)`);
  console.log(`  open      ${txUrl(r.origin.id, openHash)}`);

  const deadline = Date.now() + 15 * 60_000;
  let requested = false;
  while (Date.now() < deadline) {
    if (!requested) {
      const req = await lasnaPc.getContractEvents({ address: d.reactive, abi: REACTIVE, eventName: "RefundRequested", args: { orderId }, fromBlock: lasnaFrom });
      if (req.length) { requested = true; console.log(`  requested ${txUrl(lasna.id, req[0].transactionHash!)}`); }
    }
    const ok = await pc.getContractEvents({ address: r.oracle, abi: ORACLE, eventName: "AutoRefunded", args: { orderId }, fromBlock });
    const bad = await pc.getContractEvents({ address: r.oracle, abi: ORACLE, eventName: "AutoRefundFailed", args: { orderId }, fromBlock });
    if (ok.length || bad.length) {
      const log = (ok[0] ?? bad[0])!;
      const blk = await pc.getBlock({ blockNumber: log.blockNumber! });
      const after = (await pc.readContract({ address: r.token, abi: TOKEN, functionName: "balanceOf", args: [user.address] })) as bigint;
      console.log(`  ${ok.length ? "refunded " : "FAILED   "} ${txUrl(r.origin.id, log.transactionHash!)}`);
      console.log(`  ${Number(blk.timestamp) - order.expires} s after expiry; user balance ${before} → ${after}`);
      return;
    }
    await sleep(2_000);
  }
  throw new Error("no refund within 15 minutes; check SnapbackReactive.pendingRefunds() and its lREACT balance");
}

main().catch((e) => { console.error(e); process.exit(1); });
