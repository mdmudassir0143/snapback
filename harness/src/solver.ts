/**
 * Reference solver for Snapback orders.
 *
 *   pnpm solver                            # testnet (SOLVER_PRIVATE_KEY or PRIVATE_KEY in .env)
 *   SNAPBACK_NETWORK=local pnpm solver     # local devnet (anvil account 2)
 *
 * Watches both escrows for `Open` orders that Snapback settles, fills them on the destination, waits for the
 * attestation on the origin and finalises, so the solver is repaid. One log line per order with seconds per leg.
 *
 *   SOLVER_FILL_DELAY_MS=0      wait before filling (demo pacing)
 *   SOLVER_PAUSE_FILE=<path>    while this file exists, new orders are left for someone else to fill
 *   SOLVER_LOOKBACK_BLOCKS=300  on start, also consider orders opened this many blocks ago (skips filled ones)
 */
import { existsSync } from "node:fs";
import { decodeEventLog, pad, type Abi, type Address, type Chain, type Hex, type Log } from "viem";
import {
  NETWORK, abi, baseSepolia, deployments, isLocal, publicClient, solverAccount, txUrl, unichainSepolia, walletClient,
} from "./config.js";

const ESCROW = abi("InputSettlerEscrow.sol");
const OUTPUT = abi("OutputSettlerSimple.sol");
const ORACLE = abi("SnapbackOracle.sol");
const TOKEN = abi("TestUSD.sol");
const VAULT = abi("SolverBondVault.sol");

const POLL_MS = isLocal ? 500 : 2_000;
const FILL_DELAY_MS = Number(process.env.SOLVER_FILL_DELAY_MS || 0);
const PAUSE_FILE = process.env.SOLVER_PAUSE_FILE;
const LOOKBACK = BigInt(process.env.SOLVER_LOOKBACK_BLOCKS || 300);
const BOND_TARGET = 1_000_000_000n; // 1,000 tUSD on each origin
const MAX_UINT = 2n ** 256n - 1n;

const d = deployments();
const solver = solverAccount();
const solverId = pad(solver.address, { size: 32 }).toLowerCase() as Hex;
const reactiveId = pad(d.reactive, { size: 32 }).toLowerCase() as Hex;

type Side = { chain: Chain; name: string; escrow: Address; oracle: Address; vault: Address; token: Address; settler: Address };
const SIDES: Side[] = [
  { chain: baseSepolia, name: "Base", escrow: d.base_escrow, oracle: d.base_oracle, vault: d.base_vault, token: d.base_token, settler: d.base_output_settler },
  { chain: unichainSepolia, name: "Unichain", escrow: d.uni_escrow, oracle: d.uni_oracle, vault: d.uni_vault, token: d.uni_token, settler: d.uni_output_settler },
];
const sideOf = (chainId: number | bigint) => SIDES.find((s) => s.chain.id === Number(chainId));

type Job = { orderId: Hex; order: any; origin: Side; dest: Side; openedAt: number; filledAt?: number; fillTs?: number; attestedAt?: number; tier?: number; fromBlock: bigint };
const jobs = new Map<Hex, Job>();
const skipped = new Set<Hex>();
const ts = () => new Date().toISOString().slice(11, 19);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function send(chain: Chain, req: any) {
  const hash = await walletClient(chain, solver).writeContract({ ...req, chain, account: solver });
  const rc = await publicClient(chain).waitForTransactionReceipt({ hash, pollingInterval: 250 });
  if (rc.status !== "success") throw new Error(`reverted ${hash}`);
  return rc;
}

/** Bond on every origin (backs FAST attestations) and approvals for filling. Testnet tUSD is freely mintable. */
async function prepare() {
  for (const s of SIDES) {
    const pc = publicClient(s.chain);
    const bond = (await pc.readContract({ address: s.vault, abi: VAULT, functionName: "bondOf", args: [solver.address] })) as bigint;
    if (bond < BOND_TARGET) {
      const need = BOND_TARGET - bond;
      await send(s.chain, { address: s.token, abi: TOKEN, functionName: "mint", args: [solver.address, need] });
      await send(s.chain, { address: s.token, abi: TOKEN, functionName: "approve", args: [s.vault, need] });
      const rc = await send(s.chain, { address: s.vault, abi: VAULT, functionName: "deposit", args: [need] });
      console.log(`${ts()} bonded ${Number(need) / 1e6} tUSD on ${s.name}  ${txUrl(s.chain.id, rc.transactionHash)}`);
    }
    const allowance = (await pc.readContract({ address: s.token, abi: TOKEN, functionName: "allowance", args: [solver.address, s.settler] })) as bigint;
    if (allowance < MAX_UINT / 2n) await send(s.chain, { address: s.token, abi: TOKEN, functionName: "approve", args: [s.settler, MAX_UINT] });
  }
}

/** Why this solver won't fill an order, or undefined if it will. */
function reject(origin: Side, order: any): string | undefined {
  if (order.inputOracle.toLowerCase() !== origin.oracle.toLowerCase()) return "not settled by Snapback";
  if (order.outputs.length !== 1) return "multi-output orders are not filled by this bot";
  const out = order.outputs[0];
  if (out.oracle.toLowerCase() !== reactiveId) return "output names another oracle";
  const dest = sideOf(out.chainId);
  if (!dest || dest === origin) return "unknown destination";
  if (out.settler.toLowerCase() !== pad(dest.settler, { size: 32 }).toLowerCase()) return "unknown output settler";
  if (out.token.toLowerCase() !== pad(dest.token, { size: 32 }).toLowerCase()) return "output token is not tUSD";
  if (Number(order.fillDeadline) <= Math.floor(Date.now() / 1000) + 5) return "past its fill deadline";
  return undefined;
}

async function fill(job: Job) {
  const out = job.order.outputs[0];
  const dpc = publicClient(job.dest.chain);
  const record = (await dpc.readContract({ address: job.dest.settler, abi: OUTPUT, functionName: "getFillRecord", args: [job.orderId, out] })) as Hex;
  if (BigInt(record) !== 0n) { jobs.delete(job.orderId); return; } // someone already filled it

  const bal = (await dpc.readContract({ address: job.dest.token, abi: TOKEN, functionName: "balanceOf", args: [solver.address] })) as bigint;
  if (bal < out.amount) await send(job.dest.chain, { address: job.dest.token, abi: TOKEN, functionName: "mint", args: [solver.address, out.amount * 100n] });

  const rc = await send(job.dest.chain, {
    address: job.dest.settler, abi: OUTPUT, functionName: "fill", args: [job.orderId, out, job.order.fillDeadline, solverId],
  });
  for (const l of rc.logs) {
    try {
      const ev = decodeEventLog({ abi: OUTPUT, data: l.data, topics: l.topics }) as any;
      if (ev.eventName === "OutputFilled") job.fillTs = Number(ev.args.timestamp);
    } catch { /* other events */ }
  }
  if (job.fillTs === undefined) throw new Error("fill emitted no OutputFilled (already filled?)");
  job.filledAt = Date.now();
}

async function finaliseIfAttested(job: Job) {
  const pc = publicClient(job.origin.chain);
  if (!job.attestedAt) {
    const logs = await pc.getContractEvents({ address: job.origin.oracle, abi: ORACLE, eventName: "SnapAttested", args: { orderId: job.orderId }, fromBlock: job.fromBlock });
    if (!logs.length) return;
    job.attestedAt = Date.now();
    job.tier = Number((logs[0] as any).args.tier);
  }
  const rc = await send(job.origin.chain, {
    address: job.origin.escrow, abi: ESCROW, functionName: "finalise",
    args: [job.order, [{ timestamp: job.fillTs!, solver: solverId }], solverId, "0x"],
  });
  const t0 = job.openedAt;
  console.log(
    `${ts()} paid    ${job.orderId.slice(0, 10)}… ${job.origin.name}→${job.dest.name} ${Number(job.order.inputs[0][1]) / 1e6} tUSD  ` +
      `fill +${secs(job.filledAt! - t0)}, attested +${secs(job.attestedAt - t0)} [${job.tier === 1 ? "FAST" : "SAFE"}], ` +
      `paid +${secs(Date.now() - t0)}  ${txUrl(job.origin.chain.id, rc.transactionHash)}`,
  );
  jobs.delete(job.orderId);
}

async function main() {
  console.log(`Snapback solver on ${NETWORK} as ${solver.address}${PAUSE_FILE ? ` (pause file ${PAUSE_FILE})` : ""}`);
  await prepare();
  const next = new Map<number, bigint>();
  for (const s of SIDES) {
    const head = await publicClient(s.chain).getBlockNumber();
    next.set(s.chain.id, head > LOOKBACK ? head - LOOKBACK : 0n);
  }
  console.log(`${ts()} watching ${SIDES.map((s) => s.name).join(" and ")} for orders`);

  for (;;) {
    for (const s of SIDES) {
      const pc = publicClient(s.chain);
      try {
        const head = await pc.getBlockNumber();
        const from = next.get(s.chain.id)!;
        if (head < from) continue;
        const logs = (await pc.getContractEvents({ address: s.escrow, abi: ESCROW, eventName: "Open", fromBlock: from, toBlock: head })) as (Log & { args: any })[];
        next.set(s.chain.id, head + 1n);
        for (const l of logs) {
          const { orderId, order } = l.args as { orderId: Hex; order: any };
          if (jobs.has(orderId) || skipped.has(orderId)) continue;
          const why = reject(s, order);
          if (why) { skipped.add(orderId); if (order.inputOracle.toLowerCase() === s.oracle.toLowerCase()) console.log(`${ts()} skip    ${orderId.slice(0, 10)}… ${why}`); continue; }
          jobs.set(orderId, { orderId, order, origin: s, dest: sideOf(order.outputs[0].chainId)!, openedAt: Date.now(), fromBlock: l.blockNumber! });
        }
      } catch (e) {
        console.error(`${ts()} ${s.name}: ${(e as Error).message.split("\n")[0]}`);
      }
    }

    for (const job of [...jobs.values()]) {
      try {
        if (job.fillTs === undefined) {
          if (PAUSE_FILE && existsSync(PAUSE_FILE)) continue;
          if (Number(job.order.fillDeadline) <= Math.floor(Date.now() / 1000)) { jobs.delete(job.orderId); continue; }
          if (Date.now() - job.openedAt < FILL_DELAY_MS) continue;
          await fill(job);
        } else {
          await finaliseIfAttested(job);
        }
      } catch (e) {
        console.error(`${ts()} ${job.orderId.slice(0, 10)}…: ${(e as Error).message.split("\n")[0]}`);
        if (/already|AlreadyFilled|FilledBy/i.test((e as Error).message)) jobs.delete(job.orderId);
      }
    }
    await sleep(POLL_MS);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
