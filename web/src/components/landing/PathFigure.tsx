"use client";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useSnapshot } from "@/hooks/useSnapshot";
import { secs } from "@/lib/format";
import { median, type Order } from "@/lib/scanner";

type Leg = (o: Order) => number | undefined;
const STEPS: { title: string; body: string; leg?: { label: string; of: Leg } }[] = [
  { title: "A user opens an order", body: "Their tUSD goes into the unmodified Open Intents Framework escrow on the origin chain, naming Snapback as the oracle." },
  { title: "Reactive Network records it", body: "SnapbackReactive on Lasna subscribes to the escrow, so it knows each order's exact output and how much is at stake." },
  { title: "A solver delivers on the destination", body: "Through OIF's output settler, which emits OutputFilled.", leg: { label: "after opening", of: (o) => (o.fill ? o.fill.ts - o.open.ts : undefined) } },
  { title: "Reactive checks the fill", body: "It must match an output the order asked for exactly. If the solver's free bond covers the payout, it attests at once (Fast); otherwise it waits out the safety window (Safe).", leg: { label: "after the fill", of: (o) => (o.react && o.fill ? o.react.ts - o.fill.ts : undefined) } },
  { title: "The attestation lands on the origin", body: "A Reactive callback writes it into SnapbackOracle, the OIF input oracle the escrow trusts.", leg: { label: "after Reactive", of: (o) => (o.attest && o.react ? o.attest.ts - o.react.ts : undefined) } },
  { title: "The solver is paid", body: "finalise() on the escrow checks the proof and releases the user's tUSD to the solver, who can fill again.", leg: { label: "after the attestation", of: (o) => (o.finalised && o.attest ? o.finalised.ts - o.attest.ts : undefined) } },
];

// Arrow(s) for each step in the figure's coordinates (viewBox 0 0 600 330), with where its number sits.
type Arrow = { d: string; label?: [number, number] };
const ARROWS: Arrow[][] = [
  [{ d: "M75 66 V104", label: [82, 90] }],
  [{ d: "M190 128 H236", label: [213, 121] }],
  [{ d: "M500 66 V104", label: [507, 90] }],
  [{ d: "M424 150 H364", label: [394, 143] }],
  [{ d: "M236 246 H190", label: [213, 239] }],
  [{ d: "M160 66 V104", label: [167, 90] }, { d: "M110 150 V218" }],
];

function Figure({ active }: { active: number }) {
  const reduce = useReducedMotion();
  const tone = (i: number) => (i === active ? "var(--settled)" : i < active ? "color-mix(in srgb, var(--settled) 45%, transparent)" : "var(--rule-2)");
  const box = "fill-[var(--surface-2)] stroke-[var(--rule-2)]";
  return (
    <svg viewBox="0 0 600 330" role="img" aria-label={`Step ${active + 1} of 6: ${STEPS[active].title}`} className="w-full">
      <defs>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <marker key={i} id={`h${i}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0 L10 5 L0 10z" style={{ fill: tone(i) }} />
          </marker>
        ))}
      </defs>
      <g style={{ fill: "var(--ink-3)", fontSize: 12 }}>
        <text x="20" y="14">Origin chain</text><text x="232" y="14">Reactive Lasna</text><text x="410" y="14">Destination chain</text>
      </g>
      <g strokeWidth="1.2" style={{ fontSize: 13 }}>
        <rect className={box} x="30" y="30" width="90" height="34" rx="5" /><text x="75" y="52" textAnchor="middle" style={{ fill: "var(--ink)" }}>User</text>
        <rect className={box} x="130" y="30" width="60" height="34" rx="5" /><text x="160" y="52" textAnchor="middle" style={{ fill: "var(--ink)" }}>Solver</text>
        <rect className={box} x="30" y="106" width="160" height="44" rx="5" /><text x="110" y="133" textAnchor="middle" style={{ fill: "var(--ink)" }}>OIF escrow</text>
        <rect className={box} x="30" y="222" width="160" height="44" rx="5" /><text x="110" y="249" textAnchor="middle" style={{ fill: "var(--ink)" }}>SnapbackOracle</text>
        <rect x="240" y="106" width="120" height="160" rx="6" style={{ fill: "var(--surface)", stroke: "var(--settled)", strokeWidth: 1.6 }} />
        <text x="300" y="132" textAnchor="middle" style={{ fill: "var(--ink)", fontWeight: 600 }}>SnapbackReactive</text>
        <text x="300" y="168" textAnchor="middle" style={{ fill: "var(--ink-2)", fontSize: 11 }}>order book</text>
        <text x="300" y="186" textAnchor="middle" style={{ fill: "var(--ink-2)", fontSize: 11 }}>bond − exposure</text>
        <text x="300" y="204" textAnchor="middle" style={{ fill: "var(--ink-2)", fontSize: 11 }}>Fast or Safe</text>
        <rect className={box} x="455" y="30" width="90" height="34" rx="5" /><text x="500" y="52" textAnchor="middle" style={{ fill: "var(--ink)" }}>Solver</text>
        <rect className={box} x="428" y="106" width="144" height="44" rx="5" /><text x="500" y="133" textAnchor="middle" style={{ fill: "var(--ink)" }}>OIF output settler</text>
      </g>
      {ARROWS.map((arrows, i) => arrows.map((a, j) => (
        <g key={`${i}-${j}`}>
          <path d={a.d} fill="none" style={{ stroke: tone(i), strokeWidth: i === active ? 2.4 : 1.6, transition: "stroke 250ms" }} markerEnd={`url(#h${i})`} />
          {i === active && !reduce && (
            <motion.circle key={`dot-${active}-${j}`} r="3.5" style={{ fill: "var(--settled)", offsetPath: `path("${a.d}")` } as any}
              initial={{ offsetDistance: "0%", opacity: 0 }} animate={{ offsetDistance: "100%", opacity: [0, 1, 1, 0] }} transition={{ duration: 0.9, ease: "easeInOut" }} />
          )}
          {a.label && <text x={a.label[0]} y={a.label[1]} style={{ fill: tone(i), fontSize: 11, fontWeight: 600 }}>{i + 1}</text>}
        </g>
      )))}
    </svg>
  );
}

/** Six steps, each lighting up its hop in the figure as it scrolls into view (or when tapped). */
export function PathFigure() {
  const { snap } = useSnapshot();
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLLIElement | null)[]>([]);
  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.step));
    }, { rootMargin: "-45% 0px -45% 0px" });
    refs.current.forEach((r) => r && io.observe(r));
    return () => io.disconnect();
  }, []);
  const paid = (snap?.orders ?? []).filter((o) => o.finalised && o.attest?.tier === 1);

  return (
    <section id="how" className="scroll-mt-20 border-t border-rule">
      <div className="mx-auto grid max-w-[1240px] gap-10 px-5 py-20 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] md:gap-16 md:px-8 md:py-28">
        <div>
          <h2 className="max-w-[16ch] text-[34px] font-[560] leading-[1.04] tracking-[-0.03em] md:text-[48px]">Where the seconds go</h2>
          <p className="mt-4 max-w-[48ch] text-[16px] text-ink-2">
            Six hops across three chains. The figures beside each step are live medians from this network&apos;s fast settlements.
          </p>
          <div className="sticky top-20 mt-8 md:hidden"><div className="rounded-xl border border-rule bg-paper/95 p-3 backdrop-blur"><Figure active={active} /></div></div>
          <ol className="mt-8 grid gap-2">
            {STEPS.map((s, i) => {
              const m = s.leg ? median(paid.map(s.leg.of).filter((x): x is number => x !== undefined)) : undefined;
              return (
                <li key={s.title} data-step={i} ref={(el) => { refs.current[i] = el; }}>
                  <button onClick={() => setActive(i)} aria-current={i === active}
                    className={`w-full rounded-lg border px-4 py-4 text-left transition-colors md:py-5 ${i === active ? "border-settled bg-surface" : "border-transparent hover:bg-surface/60"}`}>
                    <div className="flex items-baseline gap-3">
                      <span className={`w-5 shrink-0 text-[13px] font-semibold tabular-nums ${i === active ? "text-settled" : "text-ink-2"}`}>{i + 1}</span>
                      <span className="flex-1 text-[16px] font-medium">{s.title}</span>
                      {m !== undefined && <span className="shrink-0 text-[13px] tabular-nums text-ink-2">{secs(m)} {s.leg!.label}</span>}
                    </div>
                    <p className="mt-1.5 pl-8 text-[14.5px] leading-relaxed text-ink-2">{s.body}</p>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
        <div className="hidden md:block">
          <div className="sticky top-28 rounded-2xl border border-rule bg-surface p-6"><Figure active={active} /></div>
        </div>
      </div>
    </section>
  );
}
