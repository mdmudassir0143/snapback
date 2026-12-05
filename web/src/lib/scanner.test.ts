import { describe, expect, it } from "vitest";
import { fullLoops, median, status, type Order } from "./scanner";

const ev = (ts: number) => ({ chainId: 84532, tx: "0x01" as const, block: 1n, ts });
const base: Order = { id: "0xaa", origin: 84532, dest: 1301, amountIn: 10n, expires: 1000, user: "0x0000000000000000000000000000000000000001", open: ev(100) };

describe("status", () => {
  it("walks the lifecycle", () => {
    expect(status(base)).toBe("open");
    expect(status({ ...base, fill: { ...ev(101), solver: "0x02" } })).toBe("filled");
    expect(status({ ...base, fill: { ...ev(101), solver: "0x02" }, react: { ...ev(102), queued: true } })).toBe("queued");
    expect(status({ ...base, attest: { ...ev(103), tier: 1 } })).toBe("attested");
    expect(status({ ...base, attest: { ...ev(103), tier: 1 }, finalised: ev(104) })).toBe("paid");
    expect(status({ ...base, refundRequested: ev(1100) })).toBe("refunding");
    expect(status({ ...base, refundRequested: ev(1100), refunded: ev(1101) })).toBe("refunded");
  });
});

describe("figures", () => {
  it("median picks the middle", () => expect(median([3, 1, 2])).toBe(2));
  it("median of nothing is undefined", () => expect(median([])).toBeUndefined());
  it("fullLoops keeps the tier and measures fill → attest", () => {
    const fast = { ...base, fill: { ...ev(100), solver: "0x02" as const }, attest: { ...ev(103), tier: 1 } };
    const safe = { ...base, fill: { ...ev(100), solver: "0x02" as const }, attest: { ...ev(230), tier: 2 } };
    expect(fullLoops([fast, safe, base], 1)).toEqual([3]);
    expect(fullLoops([fast, safe, base], 2)).toEqual([130]);
  });
});
