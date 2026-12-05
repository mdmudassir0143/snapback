/**
 * Runs one Snapback loop on live testnets and times every leg:
 *   open (origin) → fill (destination) → react (Lasna) → attest callback (origin) → finalise (origin)
 *
 *   pnpm loop                 # Base Sepolia → Unichain Sepolia
 *   pnpm loop -- --dir uni-base
 *   pnpm loop -- --runs 10
 *   pnpm loop -- --amount 5000      # larger than the solver bond → SAFE tier (waits the safety window)
 *   pnpm loop -- --runs 50 --safe-every 10   # every 10th order exceeds the bond → mixed FAST/SAFE sample
 *
 * SNAPBACK_NETWORK=local runs against scripts/local-devnet.sh instead of the testnets.
 * Results go to harness/runs/<network>/; `pnpm report` turns them into the latency table.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pad, type Address, type Chain, type Hex } from "viem";
import {
  NETWORK, ROOT, abi, baseSepolia, deployments, lasna, publicClient, solverAccount, txUrl, unichainSepolia, userAccount,
  walletClient,
} from "./config.js";

const ESCROW = abi("InputSettlerEscrow.sol");
const OUTPUT = abi("OutputSettlerSimple.sol");
const ORACLE = abi("SnapbackOracle.sol");
const REACTIVE = abi("SnapbackReactive.sol");
const TOKEN = abi("TestUSD.sol");
const VAULT = abi("SolverBondVault.sol");

const POLL_MS = 200;
const TIMEOUT_MS = 360_000; // must exceed the safety window for SAFE-tier runs
const BOND_TARGET = 1_000_000_000n; // 1,000 tUSD solver bond on each origin

type Dir = "base-uni" | "uni-base";
const args = process.argv.slice(2).filter((a) => a !== "--"); // `pnpm loop -- --x` passes the separator through
const flag = (name: string, fallback: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const dir = flag("--dir", "base-uni") as Dir;
if (dir !== "base-uni" && dir !== "uni-base") throw new Error(`--dir must be base-uni or uni-base, got ${dir}`);
const runs = Number(flag("--runs", "1"));
const amountUsd = Number(flag("--amount", "10"));
const safeEvery = Number(flag("--safe-every", "0"));
const AMOUNT_IN = BigInt(Math.round(amountUsd * 1e6));
const SAFE_AMOUNT_IN = BOND_TARGET * 2n; // exceeds the whole bond, so the attestation must wait the safety window
const out = (amountIn: bigint) => amountIn - amountIn / 1000n; // 0.1% solver spread

const d = deployments();
const route = dir === "uni-base"
  ? { origin: unichainSepolia, dest: baseSepolia, escrow: d.uni_escrow, oracle: d.uni_oracle, inToken: d.uni_token,
      vault: d.uni_vault, settler: d.base_output_settler, outToken: d.base_token }
  : { origin: baseSepolia, dest: unichainSepolia, escrow: d.base_escrow, oracle: d.base_oracle, inToken: d.base_token,
      vault: d.base_vault, settler: d.uni_output_settler, outToken: d.uni_token };

const id = (a: Address) => pad(a, { size: 32 }).toLowerCase() as Hex;
const now = () => Date.now();

const origin = publicClient(route.origin as Chain);
const dest = publicClient(route.dest as Chain);
const lasnaPc = publicClient(lasna);
const user = userAccount();
const solver = solverAccount();
const userOrigin = walletClient(route.origin as Chain, user);
const solverDest = walletClient(route.dest as Chain, solver);
const solverOrigin = walletClient(route.origin as Chain, solver);

async function send(pc: typeof origin, wc: ReturnType<typeof walletClient>, req: Parameters<typeof wc.writeContract>[0]) {
  const hash = await wc.writeContract(req);
  const receipt = await pc.waitForTransactionReceipt({ hash, pollingInterval: POLL_MS });
  if (receipt.status !== "success") throw new Error(`tx reverted: ${hash}`);
  const block = await pc.getBlock({ blockNumber: receipt.blockNumber });
  return { hash, receipt, blockTs: Number(block.timestamp), seenAt: now() };
}

/** Polls for the first event (of any of `eventNames`) for this order; returns tx, block time and first-seen time. */
async function waitForEvent(
  pc: typeof origin, address: Address, contractAbi: typeof ORACLE, eventNames: string[], orderId: Hex,
  fromBlock: bigint,
) {
  const deadline = now() + TIMEOUT_MS;
  while (now() < deadline) {
    for (const eventName of eventNames) {
      const logs = await pc.getContractEvents({ address, abi: contractAbi, eventName, args: { orderId }, fromBlock });
      if (logs.length > 0) {
        const seenAt = now();
        const log = logs[0];
        const block = await pc.getBlock({ blockNumber: log.blockNumber! });
        return {
          eventName, hash: log.transactionHash!, blockTs: Number(block.timestamp), seenAt, args: (log as any).args,
        };
      }
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  throw new Error(`timeout waiting for ${eventNames.join("|")}(${orderId})`);
}

async function ensureFunds() {
  // tUSD is freely mintable on testnets.
  const safeRuns = safeEvery > 0 ? BigInt(Math.floor(runs / safeEvery)) : 0n;
  const needIn = AMOUNT_IN * BigInt(runs) + SAFE_AMOUNT_IN * safeRuns;
  const bal = (await origin.readContract({ address: route.inToken, abi: TOKEN, functionName: "balanceOf", args: [user.address] })) as bigint;
  if (bal < needIn) await send(origin, userOrigin, { address: route.inToken, abi: TOKEN, functionName: "mint", args: [user.address, needIn - bal] } as any);
  const needOut = out(needIn);
  const sbal = (await dest.readContract({ address: route.outToken, abi: TOKEN, functionName: "balanceOf", args: [solver.address] })) as bigint;
  if (sbal < needOut) await send(dest, solverDest, { address: route.outToken, abi: TOKEN, functionName: "mint", args: [solver.address, needOut - sbal] } as any);

  const maxUint = 2n ** 256n - 1n;

  // Solver bond on the origin vault (backs FAST attestations).
  const solverOriginWc = walletClient(route.origin as Chain, solver);
  const bonded = (await origin.readContract({ address: route.vault, abi: VAULT, functionName: "bondOf", args: [solver.address] })) as bigint;
  if (bonded < BOND_TARGET) {
    const need = BOND_TARGET - bonded;
    await send(origin, solverOriginWc, { address: route.inToken, abi: TOKEN, functionName: "mint", args: [solver.address, need] } as any);
    await send(origin, solverOriginWc, { address: route.inToken, abi: TOKEN, functionName: "approve", args: [route.vault, need] } as any);
    const dep = await send(origin, solverOriginWc, { address: route.vault, abi: VAULT, functionName: "deposit", args: [need] } as any);
    console.log(`  bonded ${Number(need) / 1e6} tUSD: ${txUrl(route.origin.id, dep.hash)}`);
    await new Promise((r) => setTimeout(r, 5_000)); // let Reactive mirror the bond before the first fill
  }
  const a1 = (await origin.readContract({ address: route.inToken, abi: TOKEN, functionName: "allowance", args: [user.address, route.escrow] })) as bigint;
  if (a1 < needIn) await send(origin, userOrigin, { address: route.inToken, abi: TOKEN, functionName: "approve", args: [route.escrow, maxUint] } as any);
  const a2 = (await dest.readContract({ address: route.outToken, abi: TOKEN, functionName: "allowance", args: [solver.address, route.settler] })) as bigint;
  if (a2 < needOut) await send(dest, solverDest, { address: route.outToken, abi: TOKEN, functionName: "approve", args: [route.settler, maxUint] } as any);
}

async function runOnce(i: number, amountIn: bigint) {
  const t = Math.floor(now() / 1000);
  const output = {
    oracle: id(d.reactive),
    settler: id(route.settler),
    chainId: BigInt(route.dest.id),
    token: id(route.outToken),
    amount: out(amountIn),
    recipient: id(user.address),
    callbackData: "0x" as Hex,
    context: "0x" as Hex,
  };
  const order = {
    user: user.address,
    nonce: BigInt(now()) * 1000n + BigInt(i),
    originChainId: BigInt(route.origin.id),
    expires: t + 3600,
    fillDeadline: t + 1800,
    inputOracle: route.oracle,
    inputs: [[BigInt(route.inToken), amountIn]] as [bigint, bigint][],
    outputs: [output],
  };

  const [originFrom, lasnaFrom] = await Promise.all([origin.getBlockNumber(), lasnaPc.getBlockNumber()]);

  // 1. user opens on origin
  const open = await send(origin, userOrigin, { address: route.escrow, abi: ESCROW, functionName: "open", args: [order] } as any);
  const orderId = (await origin.readContract({ address: route.escrow, abi: ESCROW, functionName: "orderIdentifier", args: [order] })) as Hex;
  console.log(`\n[${i}] order ${orderId}`);
  console.log(`  open     ${txUrl(route.origin.id, open.hash)}`);

  // 2. solver fills on destination
  const fill = await send(dest, solverDest, {
    address: route.settler, abi: OUTPUT, functionName: "fill",
    args: [orderId, output, order.fillDeadline, id(solver.address)],
  } as any);
  console.log(`  fill     ${txUrl(route.dest.id, fill.hash)}`);

  // 3. + 4. Lasna reaction and origin attestation (watched concurrently)
  const [react, attest] = await Promise.all([
    waitForEvent(lasnaPc, d.reactive, REACTIVE, ["AttestationRequested", "AttestationQueued"], orderId, lasnaFrom),
    waitForEvent(origin, route.oracle, ORACLE, ["SnapAttested"], orderId, originFrom),
  ]);
  const tier = Number(attest.args.tier) === 1 ? "FAST" : "SAFE";
  console.log(`  react    ${txUrl(lasna.id, react.hash)}  (${react.eventName})`);
  console.log(`  attest   ${txUrl(route.origin.id, attest.hash)}  [${tier}]`);

  // 5. solver finalises on origin and is paid
  const fillTs = Number(react.args.fillTimestamp);
  const fin = await send(origin, solverOrigin, {
    address: route.escrow, abi: ESCROW, functionName: "finalise",
    args: [order, [{ timestamp: fillTs, solver: id(solver.address) }], id(solver.address), "0x"],
  } as any);
  console.log(`  finalise ${txUrl(route.origin.id, fin.hash)}`);

  const r = {
    network: NETWORK, dir, orderId, tier, amountIn: amountIn.toString(), startedAt: new Date(open.seenAt).toISOString(),
    tx: { open: open.hash, fill: fill.hash, react: react.hash, attest: attest.hash, finalise: fin.hash },
    blockTs: { open: open.blockTs, fill: fill.blockTs, react: react.blockTs, attest: attest.blockTs, finalise: fin.blockTs },
    observedMs: {
      openToFill: fill.seenAt - open.seenAt,
      fillToReact: react.seenAt - fill.seenAt,
      reactToAttest: attest.seenAt - react.seenAt,
      fillToAttest: attest.seenAt - fill.seenAt,
      fillToFinalised: fin.seenAt - fill.seenAt,
    },
    blockSeconds: {
      openToFill: fill.blockTs - open.blockTs,
      fillToReact: react.blockTs - fill.blockTs,
      reactToAttest: attest.blockTs - react.blockTs,
      fillToAttest: attest.blockTs - fill.blockTs,
      fillToFinalised: fin.blockTs - fill.blockTs,
    },
    pollMs: POLL_MS,
  };
  console.log(
    `  FULL LOOP fill→attest: ${(r.observedMs.fillToAttest / 1000).toFixed(2)} s observed ` +
      `(${r.blockSeconds.fillToAttest} s by block timestamps); solver repaid after ` +
      `${(r.observedMs.fillToFinalised / 1000).toFixed(2)} s`,
  );
  return r;
}

async function main() {
  console.log(`Snapback loop ${dir}: ${route.origin.name} → ${route.dest.name}, runs=${runs}, amount=${amountUsd} tUSD`);
  console.log(`user ${user.address} · solver ${solver.address}`);
  await ensureFunds();

  const dirOut = resolve(ROOT, "harness/runs", NETWORK);
  mkdirSync(dirOut, { recursive: true });
  const file = resolve(dirOut, `${new Date().toISOString().replace(/[:.]/g, "-")}-${dir}.json`);
  const results: Awaited<ReturnType<typeof runOnce>>[] = [];
  let failures = 0;
  for (let i = 0; i < runs; i++) {
    const safe = safeEvery > 0 && (i + 1) % safeEvery === 0;
    try {
      results.push(await runOnce(i, safe ? SAFE_AMOUNT_IN : AMOUNT_IN));
      writeFileSync(file, JSON.stringify(results, null, 2)); // saved after every run, so long samples survive interruption
    } catch (e) {
      failures++;
      console.error(`  run ${i} failed: ${(e as Error).message.split("\n")[0]}`);
      if (failures > Math.max(3, runs / 10)) throw new Error(`too many failures (${failures}); stopping`);
    }
  }
  if (failures) console.log(`\n${failures} run(s) failed and were not recorded`);

  const xs = results.filter((r) => r.tier === "FAST").map((r) => r.observedMs.fillToAttest).sort((a, b) => a - b);
  if (xs.length === 0) { console.log(`\nno FAST runs; saved ${file}`); return; }
  const q = (p: number) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))];
  console.log(`\nFAST fill→attest observed: median ${(q(0.5) / 1000).toFixed(2)} s · p95 ${(q(0.95) / 1000).toFixed(2)} s · n=${xs.length}`);
  console.log(`saved ${file}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
