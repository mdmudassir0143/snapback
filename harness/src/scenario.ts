/**
 * Integration scenarios from SPEC §11 that the loop and refund scripts do not cover.
 *
 *   pnpm scenario withdraw          # 5: bond withdrawal request → Reactive approval callback → withdraw
 *   pnpm scenario foreign-oracle    # 6: a fill naming another oracle is ignored (S4); no attestation
 *   pnpm scenario <name> -- --dir uni-base
 *
 * (Scenarios 1–4 are `pnpm loop`, `pnpm loop -- --dir uni-base`, `pnpm loop -- --amount 5000`, `pnpm refund`.)
 * Works on both networks; SNAPBACK_NETWORK=local for the devnet.
 */
import { decodeEventLog, keccak256, pad, toHex, type Address, type Chain, type Hex } from "viem";
import {
  abi, baseSepolia, deployments, lasna, publicClient, solverAccount, txUrl, unichainSepolia, walletClient,
} from "./config.js";

const OUTPUT = abi("OutputSettlerSimple.sol");
const ORACLE = abi("SnapbackOracle.sol");
const REACTIVE = abi("SnapbackReactive.sol");
const TOKEN = abi("TestUSD.sol");
const VAULT = abi("SolverBondVault.sol");

const args = process.argv.slice(2).filter((a) => a !== "--");
const name = args[0];
const dir = args.includes("--dir") ? args[args.indexOf("--dir") + 1] : "base-uni";
const d = deployments();
const r = dir === "uni-base"
  ? { origin: unichainSepolia, dest: baseSepolia, vault: d.uni_vault, oracle: d.uni_oracle, token: d.uni_token, settler: d.base_output_settler, outToken: d.base_token }
  : { origin: baseSepolia, dest: unichainSepolia, vault: d.base_vault, oracle: d.base_oracle, token: d.base_token, settler: d.uni_output_settler, outToken: d.uni_token };

const id = (a: Address) => pad(a, { size: 32 }).toLowerCase() as Hex;
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const solver = solverAccount();
const originPc = publicClient(r.origin as Chain);
const destPc = publicClient(r.dest as Chain);
const lasnaPc = publicClient(lasna);

async function send(chain: Chain, req: any) {
  const pc = publicClient(chain);
  const hash = await walletClient(chain, solver).writeContract(req);
  const receipt = await pc.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`reverted ${hash}`);
  return receipt;
}

/** Polls until `find` returns a value or the timeout passes. */
async function until<T>(what: string, find: () => Promise<T | undefined>, timeoutMs = 300_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await find();
    if (v !== undefined) return v;
    await sleep(1_000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function withdraw() {
  const AMOUNT = 1_000_000n; // 1 tUSD
  const bond = (await originPc.readContract({ address: r.vault, abi: VAULT, functionName: "bondOf", args: [solver.address] })) as bigint;
  if (bond < AMOUNT) {
    await send(r.origin, { address: r.token, abi: TOKEN, functionName: "mint", args: [solver.address, AMOUNT * 10n] });
    await send(r.origin, { address: r.token, abi: TOKEN, functionName: "approve", args: [r.vault, AMOUNT * 10n] });
    const dep = await send(r.origin, { address: r.vault, abi: VAULT, functionName: "deposit", args: [AMOUNT * 10n] });
    console.log(`  deposit   ${txUrl(r.origin.id, dep.transactionHash)}`);
    await sleep(5_000);
  }

  const [originFrom, lasnaFrom] = await Promise.all([originPc.getBlockNumber(), lasnaPc.getBlockNumber()]);
  const req = await send(r.origin, { address: r.vault, abi: VAULT, functionName: "requestWithdraw", args: [AMOUNT] });
  const ev = req.logs.map((l) => { try { return decodeEventLog({ abi: VAULT, ...l }) as any; } catch { return undefined; } })
    .find((e) => e?.eventName === "WithdrawRequested");
  const requestId = ev.args.requestId as bigint;
  console.log(`withdrawal request #${requestId} for 1 tUSD on ${r.origin.name}`);
  console.log(`  request   ${txUrl(r.origin.id, req.transactionHash)}`);

  const t0 = Date.now();
  const queued = await until("WithdrawQueued on Lasna", async () =>
    (await lasnaPc.getContractEvents({ address: d.reactive, abi: REACTIVE, eventName: "WithdrawQueued", args: { requestId }, fromBlock: lasnaFrom }))[0]);
  console.log(`  queued    ${txUrl(lasna.id, queued.transactionHash!)}`);
  const asked = await until("WithdrawApprovalRequested on Lasna", async () =>
    (await lasnaPc.getContractEvents({ address: d.reactive, abi: REACTIVE, eventName: "WithdrawApprovalRequested", args: { requestId }, fromBlock: lasnaFrom }))[0]);
  console.log(`  approve?  ${txUrl(lasna.id, asked.transactionHash!)}  (next queue cron tick)`);
  const approved = await until("WithdrawApproved on origin", async () =>
    (await originPc.getContractEvents({ address: r.vault, abi: VAULT, eventName: "WithdrawApproved", args: { requestId }, fromBlock: originFrom }))[0]);
  console.log(`  approved  ${txUrl(r.origin.id, approved.transactionHash!)}  ${((Date.now() - t0) / 1000).toFixed(1)} s after the request`);

  const before = (await originPc.readContract({ address: r.token, abi: TOKEN, functionName: "balanceOf", args: [solver.address] })) as bigint;
  const w = await send(r.origin, { address: r.vault, abi: VAULT, functionName: "withdraw", args: [requestId] });
  const after = (await originPc.readContract({ address: r.token, abi: TOKEN, functionName: "balanceOf", args: [solver.address] })) as bigint;
  console.log(`  withdrawn ${txUrl(r.origin.id, w.transactionHash)}  (+${Number(after - before) / 1e6} tUSD)`);
  if (after - before !== AMOUNT) throw new Error("withdrawn amount mismatch");
}

async function foreignOracle() {
  const AMOUNT = 1_000_000n;
  const foreign = "0x000000000000000000000000000000000000dEaD" as Address; // some other oracle
  const orderId = keccak256(toHex(`foreign-${Date.now()}`));
  const t = Math.floor(Date.now() / 1000);
  const output = {
    oracle: id(foreign), settler: id(r.settler), chainId: BigInt(r.dest.id), token: id(r.outToken), amount: AMOUNT,
    recipient: id(solver.address), callbackData: "0x" as Hex, context: "0x" as Hex,
  };
  await send(r.dest, { address: r.outToken, abi: TOKEN, functionName: "mint", args: [solver.address, AMOUNT] });
  await send(r.dest, { address: r.outToken, abi: TOKEN, functionName: "approve", args: [r.settler, AMOUNT] });

  const [originFrom, lasnaFrom] = await Promise.all([originPc.getBlockNumber(), lasnaPc.getBlockNumber()]);
  const fill = await send(r.dest, { address: r.settler, abi: OUTPUT, functionName: "fill", args: [orderId, output, t + 600, id(solver.address)] });
  console.log(`fill of ${orderId.slice(0, 18)}… on ${r.dest.name} naming oracle ${foreign}`);
  console.log(`  fill      ${txUrl(r.dest.id, fill.transactionHash)}`);

  const ignored = await until("FillIgnored on Lasna", async () =>
    (await lasnaPc.getContractEvents({ address: d.reactive, abi: REACTIVE, eventName: "FillIgnored", args: { orderId }, fromBlock: lasnaFrom }))[0], 120_000);
  const reason = Number((ignored as any).args.reason);
  console.log(`  ignored   ${txUrl(lasna.id, ignored.transactionHash!)}  (reason ${reason}${reason === 3 ? " ForeignOracle" : ""})`);
  if (reason !== 3) throw new Error(`expected ForeignOracle (3), got ${reason}`);

  await sleep(10_000);
  const attested = await originPc.getContractEvents({ address: r.oracle, abi: ORACLE, eventName: "SnapAttested", args: { orderId }, fromBlock: originFrom });
  const requested = await lasnaPc.getContractEvents({ address: d.reactive, abi: REACTIVE, eventName: "AttestationRequested", args: { orderId }, fromBlock: lasnaFrom });
  if (attested.length || requested.length) throw new Error("a foreign-oracle fill was attested");
  console.log("  no attestation requested or delivered (checked 10 s after the reaction)");
}

const scenarios: Record<string, () => Promise<void>> = { withdraw, "foreign-oracle": foreignOracle };
if (!scenarios[name]) {
  console.error(`usage: pnpm scenario <${Object.keys(scenarios).join("|")}> [-- --dir uni-base]`);
  process.exit(1);
}
scenarios[name]().catch((e) => { console.error(e); process.exit(1); });
