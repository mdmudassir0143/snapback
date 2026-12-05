import { decodeEventLog, pad, type Abi, type Address, type Hex, type Log } from "viem";
import { escrowAbi, oracleAbi, outputAbi, reactiveAbi, vaultAbi } from "@/generated/abis";
import { LASNA_ID, type Network } from "./networks";

/** One on-chain event, positioned by chain, block and block time. */
export type Ev = { chainId: number; tx: Hex; block: bigint; ts: number };

export type MandateOutput = {
  oracle: Hex; settler: Hex; chainId: bigint; token: Hex; amount: bigint; recipient: Hex; callbackData: Hex; context: Hex;
};

export type StandardOrder = {
  user: Address; nonce: bigint; originChainId: bigint; expires: number; fillDeadline: number; inputOracle: Address;
  inputs: readonly (readonly [bigint, bigint])[]; outputs: readonly MandateOutput[];
};

export type Order = {
  id: Hex;
  origin: number;
  dest: number;
  amountIn: bigint;
  expires: number;
  user: Address;
  /** The decoded order, needed to fill, finalise or refund it. Absent only in hand-built test fixtures. */
  order?: StandardOrder;
  open: Ev;
  fill?: Ev & { solver: Hex };
  /** First Reactive reaction to the fill: an immediate request (FAST) or a queue entry (SAFE). */
  react?: Ev & { queued: boolean };
  attest?: Ev & { tier: number };
  finalised?: Ev;
  refundRequested?: Ev;
  refunded?: Ev;
};

export type Solver = { origin: number; id: Hex; bond: bigint; pending: bigint; exposure: bigint; credit: bigint };
export type Withdrawal = { origin: number; solver: Hex; requestId: bigint; amount: bigint; requested: Ev; approved?: Ev; withdrawn?: Ev };
export type ChainInfo = { chainId: number; head: bigint; balance: bigint; holder: Address; ok: boolean };

export type Snapshot = {
  orders: Order[];
  solvers: Solver[];
  withdrawals: Withdrawal[];
  chains: ChainInfo[];
  reactive: { pendingRefunds: bigint; cronActive: boolean; refundCronActive: boolean; queued: bigint; safetyWindow: (dest: number) => number } | undefined;
  error?: string;
  updatedAt: number;
};

type Source = { address: Address; abi: Abi };
const lower = (a: string) => a.toLowerCase();

/** Incremental reader of every Snapback-relevant log on the three chains. One instance per network. */
export class Scanner {
  private orders = new Map<Hex, Order>();
  /** Fills and reactions seen before their order's Open (possible across chains); joined on read. */
  private early = new Map<Hex, Partial<Order>>();
  private bonds = new Map<string, { origin: number; id: Hex; bond: bigint; pending: bigint; seq: bigint }>();
  private withdrawals = new Map<string, Withdrawal>();
  private next = new Map<number, bigint>();
  private times = new Map<string, number>();
  private sources = new Map<number, Map<string, Source>>();
  private reactiveId: Hex;

  constructor(private net: Network) {
    this.reactiveId = lower(pad(net.reactive, { size: 32 })) as Hex;
    const add = (chainId: number, address: Address | undefined, abi: Abi) => {
      if (!address) return;
      if (!this.sources.has(chainId)) this.sources.set(chainId, new Map());
      this.sources.get(chainId)!.set(lower(address), { address, abi });
    };
    for (const s of net.sides) {
      add(s.chain.id, s.escrow, escrowAbi as Abi);
      add(s.chain.id, s.oracle, oracleAbi as Abi);
      add(s.chain.id, s.vault, vaultAbi as Abi);
      add(s.chain.id, s.outputSettler, outputAbi as Abi);
    }
    add(LASNA_ID, net.reactive, reactiveAbi as Abi);
  }

  /** First block worth scanning on a chain: the earliest Snapback deployment there. */
  private async startBlock(chainId: number): Promise<bigint> {
    const keys = chainId === LASNA_ID ? ["reactive_tx"]
      : chainId === this.net.sides[0].chain.id ? ["base_token_tx", "base_output_settler_tx", "base_oracle_tx"]
      : ["uni_output_settler_tx", "uni_escrow_tx", "uni_token_tx"];
    const c = this.net.client(chainId);
    let best: bigint | undefined;
    for (const k of keys) {
      const h = this.net.d[k] as Hex | undefined;
      if (!h) continue;
      const rc = await c.getTransactionReceipt({ hash: h }).catch(() => undefined);
      if (rc && (best === undefined || rc.blockNumber < best)) best = rc.blockNumber;
    }
    return best ?? (await c.getBlockNumber());
  }

  private async blockTime(chainId: number, block: bigint) {
    const k = `${chainId}:${block}`;
    if (!this.times.has(k)) this.times.set(k, Number((await this.net.client(chainId).getBlock({ blockNumber: block })).timestamp));
    return this.times.get(k)!;
  }

  private order(id: Hex): Partial<Order> {
    return this.orders.get(id) ?? this.early.get(id) ?? (this.early.set(id, { id }), this.early.get(id)!);
  }

  private async apply(chainId: number, log: Log) {
    const src = this.sources.get(chainId)?.get(lower(log.address));
    if (!src) return;
    let ev: { eventName: string; args: any };
    try {
      ev = decodeEventLog({ abi: src.abi, data: log.data, topics: log.topics }) as any;
    } catch {
      return; // an event we do not track
    }
    const e: Ev = { chainId, tx: log.transactionHash!, block: log.blockNumber!, ts: await this.blockTime(chainId, log.blockNumber!) };
    const a = ev.args;
    const side = chainId === LASNA_ID ? undefined : this.net.side(chainId);
    const isEscrow = side && lower(src.address) === lower(side.escrow);

    switch (ev.eventName) {
      case "Open": {
        if (!isEscrow || lower(a.order.inputOracle) !== lower(side!.oracle)) return;
        const early = this.early.get(a.orderId) ?? {};
        this.early.delete(a.orderId);
        const o = a.order as StandardOrder;
        this.orders.set(a.orderId, {
          ...early, id: a.orderId, origin: chainId, dest: Number(o.outputs[0]?.chainId ?? 0n), user: o.user, order: o,
          amountIn: o.inputs.reduce((t, x) => t + x[1], 0n), expires: Number(o.expires), open: e,
        } as Order);
        return;
      }
      case "OutputFilled":
        if (lower(a.output.oracle) !== this.reactiveId) return; // a fill for some other oracle
        this.order(a.orderId).fill ??= { ...e, solver: a.solver };
        return;
      case "AttestationRequested":
      case "AttestationQueued":
        this.order(a.orderId).react ??= { ...e, queued: ev.eventName === "AttestationQueued" };
        return;
      case "RefundRequested":
        this.order(a.orderId).refundRequested ??= e;
        return;
      case "SnapAttested":
        this.order(a.orderId).attest ??= { ...e, tier: Number(a.tier) };
        return;
      case "Finalised":
        if (isEscrow) this.order(a.orderId).finalised ??= e;
        return;
      case "Refunded":
        if (isEscrow) this.order(a.orderId).refunded ??= e;
        return;
      case "BondState": {
        const k = `${chainId}:${a.solver}`;
        const prev = this.bonds.get(k);
        if (!prev || a.seq >= prev.seq) this.bonds.set(k, { origin: chainId, id: a.solver, bond: a.bond, pending: a.pendingWithdraw, seq: a.seq });
        return;
      }
      case "WithdrawRequested":
        this.withdrawals.set(`${chainId}:${a.requestId}`, { origin: chainId, solver: a.solver, requestId: a.requestId, amount: a.amount, requested: e });
        return;
      case "WithdrawApproved": {
        const w = this.withdrawals.get(`${chainId}:${a.requestId}`);
        if (w) w.approved ??= e;
        return;
      }
      case "Withdrawn": {
        const w = this.withdrawals.get(`${chainId}:${a.requestId}`);
        if (w) w.withdrawn ??= e;
        return;
      }
    }
  }

  private async scanChain(chainId: number) {
    const c = this.net.client(chainId);
    if (!this.next.has(chainId)) this.next.set(chainId, await this.startBlock(chainId));
    const head = await c.getBlockNumber();
    const addresses = [...(this.sources.get(chainId)?.values() ?? [])].map((s) => s.address);
    let from = this.next.get(chainId)!;
    while (from <= head) {
      const to = from + this.net.chunk - 1n < head ? from + this.net.chunk - 1n : head;
      const logs = await c.getLogs({ address: addresses, fromBlock: from, toBlock: to });
      for (const l of logs) await this.apply(chainId, l);
      from = to + 1n;
      this.next.set(chainId, from);
    }
    return head;
  }

  async tick(): Promise<Snapshot> {
    const ids = [this.net.sides[0].chain.id, this.net.sides[1].chain.id, LASNA_ID];
    const heads = await Promise.allSettled(ids.map((id) => this.scanChain(id)));

    const holders: [number, Address][] = [...this.net.sides.map((s) => [s.chain.id, s.oracle] as [number, Address]), [LASNA_ID, this.net.reactive]];
    const chains: ChainInfo[] = await Promise.all(holders.map(async ([chainId, holder], i) => {
      const h = heads[i];
      const balance = await this.net.client(chainId).getBalance({ address: holder }).catch(() => 0n);
      return { chainId, holder, balance, head: h.status === "fulfilled" ? h.value : 0n, ok: h.status === "fulfilled" };
    }));

    const lc = this.net.client(LASNA_ID);
    const read = (functionName: string, args: unknown[] = []) =>
      lc.readContract({ address: this.net.reactive, abi: reactiveAbi as Abi, functionName, args }) as Promise<any>;
    const solvers: Solver[] = await Promise.all([...this.bonds.values()].map(async (b) => {
      const [exposure, credit] = await Promise.all([
        read("exposure", [BigInt(b.origin), b.id]).catch(() => 0n),
        read("availableCredit", [BigInt(b.origin), b.id]).catch(() => 0n),
      ]);
      return { origin: b.origin, id: b.id, bond: b.bond, pending: b.pending, exposure, credit };
    }));

    let reactive: Snapshot["reactive"];
    try {
      const [pendingRefunds, cronActive, refundCronActive, q, wBase, wUni] = await Promise.all([
        read("pendingRefunds"), read("cronActive"), read("refundCronActive"), read("queueSizes"),
        read("safetyWindow", [BigInt(this.net.sides[0].chain.id)]), read("safetyWindow", [BigInt(this.net.sides[1].chain.id)]),
      ]);
      const windows: Record<number, number> = { [this.net.sides[0].chain.id]: Number(wBase), [this.net.sides[1].chain.id]: Number(wUni) };
      reactive = { pendingRefunds, cronActive, refundCronActive, queued: q[0], safetyWindow: (dest) => windows[dest] ?? 120 };
    } catch { /* Lasna unreachable this tick */ }

    const failed = heads.find((h) => h.status === "rejected") as PromiseRejectedResult | undefined;
    return {
      orders: [...this.orders.values()].sort((a, b) => b.open.ts - a.open.ts || Number(b.open.block - a.open.block)),
      solvers,
      withdrawals: [...this.withdrawals.values()],
      chains,
      reactive,
      error: failed ? String(failed.reason?.shortMessage ?? failed.reason?.message ?? failed.reason) : undefined,
      updatedAt: Date.now(),
    };
  }
}

// ---------------------------------------------------------------- derived figures

export type Status = "open" | "filled" | "queued" | "attested" | "paid" | "refunding" | "refunded";

export function status(o: Order): Status {
  if (o.refunded) return "refunded";
  if (o.finalised) return "paid";
  if (o.attest) return "attested";
  if (o.react?.queued) return "queued";
  if (o.fill) return "filled";
  if (o.refundRequested) return "refunding";
  return "open";
}

/** Fill → attestation in seconds by block timestamps, for orders attested at `tier` (1 FAST, 2 SAFE). */
export function fullLoops(orders: Order[], tier: number): number[] {
  return orders.filter((o) => o.fill && o.attest?.tier === tier).map((o) => o.attest!.ts - o.fill!.ts);
}

export function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.ceil(0.5 * s.length) - 1];
}
