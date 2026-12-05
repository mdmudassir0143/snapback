"use client";
import { useEffect, useRef, useState } from "react";
import { useNetwork } from "@/hooks/useNetwork";
import { useSnapshot } from "@/hooks/useSnapshot";
import { secs } from "@/lib/format";
import { BASELINES } from "@/lib/networks";
import { fullLoops, median } from "@/lib/scanner";

const MAX = 3 * 3600;
const TICKS = [1, 10, 60, 600, 3600];
/** Bars use 85% of the track so the value label after the longest one stays on screen. */
const pos = (s: number) => (Math.log10(Math.max(1, Math.min(MAX, s))) / Math.log10(MAX)) * 85;

type Row = { name: string; s: number; tone: "fast" | "safe" | "base"; note: string };

/** Time until a solver can be repaid: Snapback's live medians against the published mainnet medians. Log scale. */
export function Compare() {
  const { net } = useNetwork();
  const { snap } = useSnapshot();
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setShown(true), { threshold: 0.35 });
    if (ref.current) io.observe(ref.current);
    return () => io.disconnect();
  }, []);

  const fastXs = snap ? fullLoops(snap.orders, 1) : [];
  const fast = median(fastXs);
  const safe = median(snap ? fullLoops(snap.orders, 2) : []);
  const rows: Row[] = [
    ...(fast !== undefined ? [{ name: "Snapback, fast", s: fast, tone: "fast" as const, note: `live median, ${fastXs.length} settlements` }] : []),
    ...(safe !== undefined ? [{ name: "Snapback, safe", s: safe, tone: "safe" as const, note: "fills above the solver's bond" }] : []),
    ...BASELINES.map((b) => ({ name: b.name, s: b.seconds, tone: "base" as const, note: "mainnet median" })),
  ];
  // Capital turnaround (fill → paid), the same figure the latency report uses for fills per hour.
  const turn = median((snap?.orders ?? []).filter((o) => o.fill && o.finalised && o.attest?.tier === 1).map((o) => o.finalised!.ts - o.fill!.ts));
  const perHour = turn ? Math.floor(3600 / turn) : undefined;
  const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  const n = Math.round(3600 / BASELINES[0].seconds);
  const baselinePerHour = WORDS[n] ?? String(n);

  return (
    <section aria-labelledby="compare-title" className="border-t border-rule">
      <div className="mx-auto max-w-[1240px] px-5 py-24 md:px-8 md:py-32">
        <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-end">
          <h2 id="compare-title" className="text-[34px] font-[560] leading-[1.04] tracking-[-0.03em] md:text-[48px]">
            How long a solver waits to be repaid
          </h2>
          <p className="max-w-[46ch] text-[16px] leading-relaxed text-ink-2 md:justify-self-end">
            Until the origin chain accepts proof of the fill, the solver&apos;s money is spent and not yet back. Mainnet
            figures are medians from arXiv 2602.17805; Snapback&apos;s are measured live{net?.name === "local" ? " on the local devnet, with an emulated Reactive Network" : ""}.
          </p>
        </div>

        <div ref={ref} className="mt-16" role="img" aria-label={rows.map((r) => `${r.name} ${secs(r.s)}`).join(", ")}>
          <div className="grid gap-y-5">
            {rows.map((r, i) => (
              <div key={r.name} className="grid grid-cols-[132px_minmax(0,1fr)] items-center gap-4 md:grid-cols-[180px_minmax(0,1fr)]">
                <div className="text-[14px]">
                  <div className={r.tone === "base" ? "text-ink-2" : "font-medium text-ink"}>{r.name}</div>
                  <div className="text-[12px] text-ink-3">{r.note}</div>
                </div>
                <div className="relative h-9">
                  <div
                    className={`absolute inset-y-[9px] left-0 rounded-r-[3px] ${r.tone === "fast" ? "bg-settled" : r.tone === "safe" ? "bg-waiting" : "bg-[#2b313a]"}`}
                    style={{
                      width: shown ? `${Math.max(pos(r.s), 0.8)}%` : "0%",
                      transition: `width 900ms var(--ease-out) ${i * 70}ms`,
                    }}
                  />
                  <span className="tnum absolute top-1/2 -translate-y-1/2 whitespace-nowrap pl-3 text-[15px] font-medium transition-opacity duration-500"
                    style={{ left: `${Math.max(pos(r.s), 0.8)}%`, opacity: shown ? 1 : 0, transitionDelay: `${400 + i * 70}ms`, color: r.tone === "fast" ? "var(--settled)" : r.tone === "safe" ? "var(--waiting)" : "var(--ink)" }}>
                    {secs(r.s)}
                  </span>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-[132px_minmax(0,1fr)] gap-4 md:grid-cols-[180px_minmax(0,1fr)]">
            <div />
            <div className="relative h-5 border-t border-rule-2">
              {TICKS.map((t) => (
                <span key={t} className={`tnum absolute top-2 -translate-x-1/2 text-[12px] text-ink-3 first:translate-x-0 ${t === 10 ? "hidden sm:inline" : ""}`} style={{ left: `${pos(t)}%` }}>{secs(t)}</span>
              ))}
            </div>
          </div>
        </div>

        {perHour !== undefined && (
          <p className="mt-20 max-w-[30ch] text-[28px] font-[480] leading-[1.2] tracking-[-0.02em] md:text-[36px]">
            Repaid that fast, one dollar of solver capital backs{" "}
            <span className="text-settled">{perHour.toLocaleString("en-US")} fills an hour</span>. At deBridge&apos;s, about {baselinePerHour}.
          </p>
        )}
      </div>
    </section>
  );
}
