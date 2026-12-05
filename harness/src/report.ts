/**
 * Builds the latency table (SPEC §10) from harness/runs/<network>/*.json.
 *
 *   pnpm report                              # testnet runs → reports/latency-testnet.{md,json,csv}
 *   SNAPBACK_NETWORK=local pnpm report       # local devnet runs (emulated Reactive; not evidence)
 *
 * Primary numbers are wall-clock observations by the harness (200 ms polling); block-timestamp deltas are reported
 * alongside because they are independently checkable on the explorers (1 s granularity).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { NETWORK, ROOT, explorers } from "./config.js";

type Run = {
  network?: string; dir: "base-uni" | "uni-base"; orderId: string; tier: "FAST" | "SAFE"; amountIn: string;
  startedAt?: string;
  tx: Record<string, string>;
  observedMs: Record<string, number>;
  blockSeconds: Record<string, number>;
};

/** Published medians for the time until a solver is repaid (arXiv 2602.17805, §1 of the spec). */
export const BASELINES = [
  { name: "deBridge", seconds: 989 },
  { name: "Mayan", seconds: 1281 },
  { name: "Across", seconds: 7200 },
];

const LEGS = [
  { key: "openToFill", label: "L0 user wait (open → fill)" },
  { key: "fillToReact", label: "L1 observe (fill → Lasna react)" },
  { key: "reactToAttest", label: "L2 deliver (react → attest)" },
  { key: "fillToAttest", label: "**FULL loop (fill → attest)**" },
  { key: "fillToFinalised", label: "Capital turnaround (fill → finalised)" },
] as const;

const DIRS = { "base-uni": "Base Sepolia → Unichain Sepolia", "uni-base": "Unichain Sepolia → Base Sepolia" } as const;

function quantile(sorted: number[], p: number) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

function stats(xs: number[]) {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return { n: s.length, median: quantile(s, 0.5), p95: quantile(s, 0.95), max: s[s.length - 1] ?? NaN };
}

function load(): Run[] {
  const dir = resolve(ROOT, "harness/runs", NETWORK);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => JSON.parse(readFileSync(resolve(dir, f), "utf8")) as Run[])
    .filter((r) => r.observedMs?.fillToAttest !== undefined);
}

const fmt = (x: number) => (Number.isFinite(x) ? (x >= 100 ? x.toFixed(0) : x.toFixed(2)) : "–");

function main() {
  const runs = load();
  if (!runs.length) {
    console.log(`no runs in harness/runs/${NETWORK}/ yet; run pnpm loop first`);
    return;
  }

  const groups: Record<string, unknown> = {};
  const md: string[] = [];
  md.push(`# Snapback latency: ${NETWORK}`, "");
  if (NETWORK === "local") {
    md.push(
      "> **Local devnet, emulated Reactive Network.** These numbers exercise the harness and contracts end to end;",
      "> they say nothing about real network latency. Testnet results are in `latency-testnet.md`.", "",
    );
  }
  const first = runs.map((r) => r.startedAt).filter(Boolean).sort()[0];
  const last = runs.map((r) => r.startedAt).filter(Boolean).sort().at(-1);
  md.push(
    `${runs.length} orders${first ? `, ${first.slice(0, 16).replace("T", " ")} → ${last!.slice(0, 16).replace("T", " ")} UTC` : ""}. ` +
      "Seconds; wall-clock observed by the harness (200 ms polling), block-timestamp delta in brackets.", "",
  );

  for (const dir of Object.keys(DIRS) as (keyof typeof DIRS)[]) {
    for (const tier of ["FAST", "SAFE"] as const) {
      const rs = runs.filter((r) => r.dir === dir && r.tier === tier);
      if (!rs.length) continue;
      md.push(`## ${DIRS[dir]}: ${tier} (n = ${rs.length})`, "", "| Leg | median | p95 | max |", "|---|---|---|---|");
      const g: Record<string, unknown> = {};
      for (const leg of LEGS) {
        const o = stats(rs.map((r) => r.observedMs[leg.key] / 1000));
        const b = stats(rs.map((r) => r.blockSeconds[leg.key]));
        if (!o.n) continue;
        g[leg.key] = { observed: o, block: b };
        md.push(`| ${leg.label} | ${fmt(o.median)} [${fmt(b.median)}] | ${fmt(o.p95)} [${fmt(b.p95)}] | ${fmt(o.max)} [${fmt(b.max)}] |`);
      }
      groups[`${dir}/${tier}`] = { n: rs.length, legs: g };
      md.push("");
    }
  }

  // Headline: FAST full loop across both directions, against the published medians.
  const fast = runs.filter((r) => r.tier === "FAST");
  const full = stats(fast.map((r) => r.observedMs.fillToAttest / 1000));
  const turn = stats(fast.map((r) => r.observedMs.fillToFinalised / 1000));
  if (full.n) {
    md.push(
      "## Against published refill times", "",
      `Median time from fill until the solver can be repaid. Snapback FAST: **${fmt(full.median)} s** (n = ${full.n}, both directions).`, "",
      "| Protocol | median (s) | Snapback is faster by |", "|---|---|---|",
      `| **Snapback FAST** | **${fmt(full.median)}** | – |`,
      ...BASELINES.map((x) => `| ${x.name} | ${x.seconds.toLocaleString("en-US")} | ${Math.round(x.seconds / full.median).toLocaleString("en-US")}× |`),
      "",
      "Baselines: median solver repayment latency on production mainnets as reported in arXiv 2602.17805. " +
        (NETWORK === "local" ? "Snapback here is the local emulation, so this comparison is illustrative only." :
          "Snapback is measured on public testnets (Lasna, Base Sepolia, Unichain Sepolia)."), "",
      "## Capital reuse", "",
      `Median capital turnaround (fill → finalised) is ${fmt(turn.median)} s, so one dollar of solver inventory can back ` +
        `about **${Math.floor(3600 / turn.median).toLocaleString("en-US")} fills per hour** (3600 / turnaround), versus ` +
        BASELINES.map((x) => `${(3600 / x.seconds).toFixed(1)} at ${x.name}'s median`).join(", ") + ".", "",
    );
  }

  // Evidence: one fully linked example per direction.
  if (NETWORK !== "local") {
    md.push("## Example transactions", "");
    for (const dir of Object.keys(DIRS) as (keyof typeof DIRS)[]) {
      const r = runs.find((x) => x.dir === dir && x.tier === "FAST");
      if (!r) continue;
      const [o, dch] = dir === "base-uni" ? [84532, 1301] : [1301, 84532];
      const link = (c: number, h: string) => `[${h.slice(0, 10)}…](${explorers[c]}/tx/${h})`;
      md.push(
        `**${DIRS[dir]}**, order \`${r.orderId.slice(0, 18)}…\`: open ${link(o, r.tx.open)} → fill ${link(dch, r.tx.fill)} → ` +
          `react ${link(5318007, r.tx.react)} → attest ${link(o, r.tx.attest)} → finalise ${link(o, r.tx.finalise)}`, "",
      );
    }
  }

  const outDir = resolve(ROOT, "reports");
  mkdirSync(outDir, { recursive: true });
  const base = resolve(outDir, `latency-${NETWORK}`);
  writeFileSync(`${base}.md`, md.join("\n"));
  writeFileSync(`${base}.json`, JSON.stringify({
    network: NETWORK, generatedAt: new Date().toISOString(), orders: runs.length,
    fastFullLoop: full, fastTurnaround: turn, baselines: BASELINES, groups,
  }, null, 2));
  const cols = ["dir", "tier", "orderId", "amountIn", ...LEGS.map((l) => `${l.key}_ms`), ...LEGS.map((l) => `${l.key}_block_s`),
    "open", "fill", "react", "attest", "finalise"];
  const rows = runs.map((r) => [r.dir, r.tier, r.orderId, r.amountIn, ...LEGS.map((l) => r.observedMs[l.key] ?? ""),
    ...LEGS.map((l) => r.blockSeconds[l.key] ?? ""), r.tx.open, r.tx.fill, r.tx.react, r.tx.attest, r.tx.finalise].join(","));
  writeFileSync(`${base}.csv`, [cols.join(","), ...rows].join("\n") + "\n");

  console.log(md.join("\n"));
  console.log(`\nwrote ${base}.{md,json,csv}`);
}

main();
