import { describe, expect, it } from "vitest";
import { pad } from "viem";
import { buildOrder, quote, trackerSteps } from "./order";
import type { Order } from "./scanner";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const origin = { key: "base", chain: { id: 84532 }, escrow: A(1), oracle: A(2), vault: A(3), token: A(4), outputSettler: A(5) } as any;
const dest = { key: "uni", chain: { id: 1301 }, escrow: A(11), oracle: A(12), vault: A(13), token: A(14), outputSettler: A(15) } as any;
const user = A(99);

describe("buildOrder", () => {
  const o = buildOrder({ user, origin, dest, reactive: A(77), amountIn: 10_000_000n, now: 1_000, nonce: 5n });
  it("collects the input on the origin", () => {
    expect(o.inputs).toEqual([[BigInt(A(4)), 10_000_000n]]);
    expect(o.inputOracle).toBe(A(2));
    expect(o.originChainId).toBe(84532n);
    expect(o.user).toBe(user);
  });
  it("asks for the output on the destination minus the 0.1% spread, settled by Snapback", () => {
    const out = o.outputs[0];
    expect(out.amount).toBe(9_990_000n);
    expect(out.oracle).toBe(pad(A(77), { size: 32 }).toLowerCase());
    expect(out.settler).toBe(pad(A(15), { size: 32 }).toLowerCase());
    expect(out.token).toBe(pad(A(14), { size: 32 }).toLowerCase());
    expect(out.recipient).toBe(pad(user, { size: 32 }).toLowerCase());
    expect(out.chainId).toBe(1301n);
  });
  it("gives solvers 30 minutes and the user a refund after an hour", () => {
    expect(o.fillDeadline - 1_000).toBe(1_800);
    expect(o.expires - 1_000).toBe(3_600);
  });
  it("quote matches the order", () => expect(quote(10_000_000n)).toBe(9_990_000n));
});

const ev = (ts: number) => ({ chainId: 84532, tx: "0x01" as const, block: 1n, ts });
const base: Order = { id: "0xaa", origin: 84532, dest: 1301, amountIn: 10n, expires: 5_000, user, open: ev(100) };
const states = (o: Order | undefined) => trackerSteps(o).map((s) => s.state).join(" ");

describe("trackerSteps", () => {
  it("nothing yet: opening is active", () => expect(states(undefined)).toBe("active todo todo todo todo"));
  it("opened: waiting for a solver", () => expect(states(base)).toBe("done active todo todo todo"));
  it("filled: waiting for Reactive", () => expect(states({ ...base, fill: { ...ev(101), solver: "0x02" } })).toBe("done done active todo todo"));
  it("attested: waiting for the solver to claim", () =>
    expect(states({ ...base, fill: { ...ev(101), solver: "0x02" }, react: { ...ev(102), queued: false }, attest: { ...ev(103), tier: 1 } })).toBe("done done done done active"));
  it("paid: all done", () =>
    expect(states({ ...base, fill: { ...ev(101), solver: "0x02" }, react: { ...ev(102), queued: false }, attest: { ...ev(103), tier: 1 }, finalised: ev(104) })).toBe("done done done done done"));
  it("an attestation seen before the reaction still counts the reaction done", () =>
    expect(states({ ...base, fill: { ...ev(101), solver: "0x02" }, attest: { ...ev(103), tier: 1 } })).toBe("done done done done active"));
  it("carries timestamps and transactions", () => {
    const s = trackerSteps({ ...base, fill: { ...ev(101), solver: "0x02" } });
    expect(s[1]).toMatchObject({ key: "fill", at: 101, tx: "0x01" });
  });
});
