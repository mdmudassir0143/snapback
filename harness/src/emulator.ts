/**
 * Local Reactive Network emulator (devnet only; started by scripts/local-devnet.sh).
 *
 * Plays the parts of the Reactive Network that the anvil devnet lacks:
 *   1. Event delivery: polls the origin/destination anvils, matches every log against the subscriptions that
 *      SnapbackReactive registered with MockSystem (0x8888…8888), and calls `react(LogRecord)` from SYSTEM.
 *   2. Cron: while subscribed, emits Cron10 every CRON10_MS and Cron100 every CRON100_MS into `react`.
 *   3. Callback delivery: reads the callbacks SnapbackReactive requested from MockSystem and sends them from the
 *      stand-in callback proxy, with the requesting contract written into argument 0 (as the real proxy does).
 *
 * It mimics the protocol, not its timing: local latencies are not evidence for the real network.
 */
import {
  createWalletClient, encodeAbiParameters, toEventSelector, type AbiEvent, http, numberToHex, padHex, type Address, type Chain, type Hex, type Log,
} from "viem";
import { abi, baseSepolia, deployments, isLocal, lasna, publicClient, rpcFor, unichainSepolia } from "./config.js";

if (!isLocal) throw new Error("the emulator only runs against the local devnet (SNAPBACK_NETWORK=local)");

const SYSTEM: Address = "0x8888888888888888888888888888888888888888";
const PROXY: Address = "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720"; // anvil account 9; see deploy-testnet.sh
const LEGACY_SYSTEM: Address = "0x0000000000000000000000000000000000fffFfF";
const REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313adn;
const CRON10 = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687n;
const CRON100 = 0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70n;

const POLL_MS = Number(process.env.EMULATOR_POLL_MS || 250);
const CRON10_MS = Number(process.env.CRON10_MS || 10_000);
const CRON100_MS = Number(process.env.CRON100_MS || 100_000);

const REACTIVE = abi("SnapbackReactive.sol");
const MOCK = abi("MockSystem.sol");
const d = deployments();

/** topic0 → event name, for readable logs. */
const eventNames = new Map<string, string>();
for (const f of ["InputSettlerEscrow.sol", "OutputSettlerSimple.sol", "SolverBondVault.sol"]) {
  for (const item of abi(f)) if (item.type === "event") eventNames.set(toEventSelector(item as AbiEvent), item.name);
}

const chains: Record<number, Chain> = { [baseSepolia.id]: baseSepolia, [unichainSepolia.id]: unichainSepolia };
const pcs: Record<number, ReturnType<typeof publicClient>> = { [lasna.id]: publicClient(lasna), [baseSepolia.id]: publicClient(baseSepolia), [unichainSepolia.id]: publicClient(unichainSepolia) };
const lasnaPc = pcs[lasna.id];
const wallet = (chain: Chain, account: Address) => createWalletClient({ chain, account, transport: http(rpcFor(chain)) });
const systemWc = wallet(lasna, SYSTEM);
const proxyWc: Record<number, ReturnType<typeof wallet>> = {
  [baseSepolia.id]: wallet(baseSepolia, PROXY),
  [unichainSepolia.id]: wallet(unichainSepolia, PROXY),
};

type Sub = { chainId: bigint; contract_: Address; topic0: bigint; active: boolean };
type LogRecord = {
  chainId: bigint; contractAddress: Address; topic0: bigint; topic1: bigint; topic2: bigint; topic3: bigint; data: Hex;
  blockNumber: bigint; opCode: bigint; blockHash: bigint; txHash: bigint; logIndex: bigint;
};

const ts = () => new Date().toISOString().slice(11, 23);
const short = (h: string) => `${h.slice(0, 10)}…`;

async function impersonate() {
  const ether = numberToHex(10n ** 24n);
  await lasnaPc.request({ method: "anvil_impersonateAccount" as any, params: [SYSTEM] as any });
  await lasnaPc.request({ method: "anvil_setBalance" as any, params: [SYSTEM, ether] as any });
  for (const id of [baseSepolia.id, unichainSepolia.id]) {
    await pcs[id].request({ method: "anvil_impersonateAccount" as any, params: [PROXY] as any });
    await pcs[id].request({ method: "anvil_setBalance" as any, params: [PROXY, ether] as any });
  }
}

async function subscriptions(): Promise<Sub[]> {
  const n = (await lasnaPc.readContract({ address: SYSTEM, abi: MOCK, functionName: "subCount" })) as bigint;
  const out: Sub[] = [];
  for (let i = 0n; i < n; i++) {
    out.push((await lasnaPc.readContract({ address: SYSTEM, abi: MOCK, functionName: "sub", args: [i] })) as Sub);
  }
  return out.filter((s) => s.active);
}

function matches(subs: Sub[], chainId: number, emitter: Address, topic0: bigint) {
  return subs.some((s) =>
    (s.chainId === 0n || s.chainId === BigInt(chainId)) &&
    (s.contract_ === "0x0000000000000000000000000000000000000000" || s.contract_.toLowerCase() === emitter.toLowerCase()) &&
    (s.topic0 === REACTIVE_IGNORE || s.topic0 === topic0));
}

function record(chainId: number, l: Log): LogRecord {
  const t = l.topics.map((x) => BigInt(x));
  return {
    chainId: BigInt(chainId), contractAddress: l.address, topic0: t[0] ?? 0n, topic1: t[1] ?? 0n, topic2: t[2] ?? 0n,
    topic3: t[3] ?? 0n, data: l.data, blockNumber: l.blockNumber!, opCode: BigInt(l.topics.length),
    blockHash: BigInt(l.blockHash!), txHash: BigInt(l.transactionHash!), logIndex: BigInt(l.logIndex!),
  };
}

let delivered = 0n;

async function react(rec: LogRecord, label: string) {
  const hash = await systemWc.writeContract({ address: d.reactive, abi: REACTIVE, functionName: "react", args: [rec], gas: 3_000_000n, chain: lasna } as any);
  const rc = await lasnaPc.waitForTransactionReceipt({ hash, pollingInterval: 100 });
  console.log(`${ts()} react    ${label.padEnd(22)} lasna ${short(hash)} ${rc.status === "success" ? "" : "REVERTED"}`);
  await deliverCallbacks();
}

async function deliverCallbacks() {
  const n = (await lasnaPc.readContract({ address: SYSTEM, abi: MOCK, functionName: "callbackCount" })) as bigint;
  for (; delivered < n; delivered++) {
    const cb = (await lasnaPc.readContract({ address: SYSTEM, abi: MOCK, functionName: "callback", args: [delivered] })) as {
      requester: Address; chainId: bigint; recipient: Address; gasLimit: bigint; payload: Hex;
    };
    const id = Number(cb.chainId);
    const wc = proxyWc[id];
    if (!wc) { console.log(`${ts()} callback to unknown chain ${id} skipped`); continue; }
    // The proxy overwrites the first argument (reserved address(0)) with the reactive contract's address.
    const payload = (cb.payload.slice(0, 10) + padHex(cb.requester, { size: 32 }).slice(2) + cb.payload.slice(74)) as Hex;
    const hash = await wc.sendTransaction({ to: cb.recipient, data: payload, gas: cb.gasLimit + 60_000n, chain: chains[id] } as any);
    const rc = await pcs[id].waitForTransactionReceipt({ hash, pollingInterval: 100 });
    console.log(`${ts()} callback ${cb.payload.slice(0, 10).padEnd(22)} ${chains[id].name.split(" ")[0].toLowerCase().padEnd(5)} ${short(hash)} ${rc.status === "success" ? "" : "REVERTED"}`);
  }
}

async function main() {
  await impersonate();
  const next: Record<number, bigint> = {};
  for (const id of [baseSepolia.id, unichainSepolia.id]) next[id] = (await pcs[id].getBlockNumber()) + 1n;
  let lastCron10 = Date.now();
  let lastCron100 = Date.now();
  console.log(`emulating Reactive for ${d.reactive} (poll ${POLL_MS} ms, Cron10 ${CRON10_MS} ms, Cron100 ${CRON100_MS} ms)`);

  for (;;) {
    const subs = await subscriptions();

    // 1. origin/destination logs, merged across chains in block-time order
    const batch: { chainId: number; log: Log; time: bigint }[] = [];
    for (const id of [baseSepolia.id, unichainSepolia.id]) {
      const head = await pcs[id].getBlockNumber();
      if (head < next[id]) continue;
      const logs = await pcs[id].getLogs({ fromBlock: next[id], toBlock: head });
      const times = new Map<bigint, bigint>();
      for (const l of logs) {
        if (!l.topics[0] || !matches(subs, id, l.address, BigInt(l.topics[0]))) continue;
        if (!times.has(l.blockNumber!)) times.set(l.blockNumber!, (await pcs[id].getBlock({ blockNumber: l.blockNumber! })).timestamp);
        batch.push({ chainId: id, log: l, time: times.get(l.blockNumber!)! });
      }
      next[id] = head + 1n;
    }
    batch.sort((a, b) => (a.time === b.time ? 0 : a.time < b.time ? -1 : 1));
    for (const { chainId, log } of batch) {
      const name = eventNames.get(log.topics[0]!) ?? log.topics[0]!.slice(0, 10);
      await react(record(chainId, log), `${chains[chainId].name.split(" ")[0]}:${name}`);
    }

    // 2. cron, only while SnapbackReactive is subscribed to it
    const cronLog = (topic: bigint): LogRecord => ({
      chainId: BigInt(lasna.id), contractAddress: LEGACY_SYSTEM, topic0: topic, topic1: 0n, topic2: 0n, topic3: 0n,
      data: encodeAbiParameters([{ type: "uint256" }], [0n]), blockNumber: 0n, opCode: 1n, blockHash: 0n, txHash: 0n, logIndex: 0n,
    });
    if (Date.now() - lastCron10 >= CRON10_MS) {
      lastCron10 = Date.now();
      if (matches(subs, lasna.id, LEGACY_SYSTEM, CRON10)) await react(cronLog(CRON10), "Cron10");
    }
    if (Date.now() - lastCron100 >= CRON100_MS) {
      lastCron100 = Date.now();
      if (matches(subs, lasna.id, LEGACY_SYSTEM, CRON100)) await react(cronLog(CRON100), "Cron100");
    }

    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
