import { pad, type Address, type Hex } from "viem";
import type { Side } from "./networks";
import type { Ev, MandateOutput, Order, StandardOrder } from "./scanner";

/** The reference solver keeps 0.1% as its spread; the order asks for the rest on the destination. */
export const quote = (amountIn: bigint) => amountIn - amountIn / 1000n;
export const FILL_WINDOW_S = 1_800; // solvers have 30 minutes to fill
export const EXPIRY_S = 3_600; // after an hour an unfilled order can be refunded

const id32 = (a: Address) => pad(a, { size: 32 }).toLowerCase() as Hex;

/** A single-output OIF StandardOrder that Snapback settles: input on `origin`, tUSD out on `dest`. */
export function buildOrder(p: { user: Address; origin: Side; dest: Side; reactive: Address; amountIn: bigint; now: number; nonce: bigint }): StandardOrder {
  const output: MandateOutput = {
    oracle: id32(p.reactive),
    settler: id32(p.dest.outputSettler),
    chainId: BigInt(p.dest.chain.id),
    token: id32(p.dest.token),
    amount: quote(p.amountIn),
    recipient: id32(p.user),
    callbackData: "0x",
    context: "0x",
  };
  return {
    user: p.user,
    nonce: p.nonce,
    originChainId: BigInt(p.origin.chain.id),
    expires: p.now + EXPIRY_S,
    fillDeadline: p.now + FILL_WINDOW_S,
    inputOracle: p.origin.oracle,
    inputs: [[BigInt(p.origin.token), p.amountIn]],
    outputs: [output],
  };
}

export type StepKey = "open" | "fill" | "react" | "attest" | "paid";
export type Step = { key: StepKey; state: "done" | "active" | "todo"; at?: number; tx?: Hex; chainId?: number };

/** The five visible stages of an order, from the chain events the scanner has seen (undefined = not opened yet). */
export function trackerSteps(o: Order | undefined): Step[] {
  // A later event implies the earlier ones happened even if their log has not been read yet.
  const evs: [StepKey, Ev | undefined][] = [
    ["open", o?.open], ["fill", o?.fill], ["react", o?.react], ["attest", o?.attest], ["paid", o?.finalised],
  ];
  let last = -1;
  evs.forEach(([, e], i) => { if (e) last = i; });
  return evs.map(([key, e], i) => ({
    key,
    state: i <= last ? "done" : i === last + 1 ? "active" : "todo",
    at: e?.ts,
    tx: e?.tx,
    chainId: e?.chainId,
  }));
}
