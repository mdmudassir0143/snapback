import { formatUnits } from "viem";

export const short = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;
export const tusd = (x: bigint, digits = 2) =>
  Number(formatUnits(x, 6)).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits });
export const eth = (x: bigint) => Number(formatUnits(x, 18)).toLocaleString("en-US", { maximumFractionDigits: 4 });

/** Seconds for people: 2.1 s, 45 s, 2.5 min, 1.2 h. */
export function secs(s: number): string {
  const t = (x: string) => x.replace(/\.0$/, "");
  if (s < 10) return `${t(s.toFixed(1))} s`;
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${t((s / 60).toFixed(s < 600 ? 1 : 0))} min`;
  return `${t((s / 3600).toFixed(1))} h`;
}

/** Parses a user-typed tUSD amount into 6-decimal units, or undefined if it isn't a positive number. */
export function parseTusd(input: string): bigint | undefined {
  const s = input.trim().replace(/,/g, "");
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return undefined;
  const [w, f = ""] = s.split(".");
  const v = BigInt(w || "0") * 1_000_000n + BigInt((f + "000000").slice(0, 6));
  return v > 0n ? v : undefined;
}
