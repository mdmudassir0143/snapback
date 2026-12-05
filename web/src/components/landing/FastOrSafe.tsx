"use client";
import { useState } from "react";
import { useSnapshot } from "@/hooks/useSnapshot";
import { secs, tusd } from "@/lib/format";
import { BASE_ID, UNI_ID } from "@/lib/networks";

const DEFAULT_BOND = 1_000_000_000n; // 1,000 tUSD: the reference solver's bond

/** The tier rule, live: an order fits in the solver's free bond (Fast) or waits out the safety window (Safe). */
export function FastOrSafe() {
  const { snap } = useSnapshot();
  const [size, setSize] = useState(250);
  const best = snap?.solvers.filter((s) => s.origin === BASE_ID).sort((a, b) => (b.credit > a.credit ? 1 : -1))[0];
  const bond = best && best.bond > 0n ? best.credit : DEFAULT_BOND;
  const bondUsd = Number(bond) / 1e6;
  const windowS = snap?.reactive?.safetyWindow(UNI_ID) ?? 120;
  const max = Math.max(2000, Math.ceil((bondUsd * 2) / 500) * 500);
  const fast = size <= bondUsd;
  const pct = (x: number) => `${Math.min(100, (x / max) * 100)}%`;

  return (
    <section className="border-t border-rule">
      <div className="mx-auto grid max-w-[1240px] gap-10 px-5 py-20 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:gap-16 md:px-8 md:py-28">
        <div>
          <h2 className="max-w-[14ch] text-[34px] font-[560] leading-[1.04] tracking-[-0.03em] md:text-[48px]">Fast when it&apos;s backed, safe when it isn&apos;t</h2>
          <p className="mt-4 max-w-[48ch] text-[16px] leading-relaxed text-ink-2">
            Reactive sees a fill before the destination chain is final. So the oracle only vouches for it at once when the solver
            has posted a bond covering the payout. That part of the bond stays locked for {secs(windowS)}, until the fill is
            safely final. Anything bigger waits out the same {secs(windowS)} first.
          </p>
        </div>
        <div className="rounded-2xl border border-rule bg-surface p-6 md:p-8">
          <label htmlFor="size" className="flex items-baseline justify-between text-[14px]">
            <span className="text-ink-2">Order size</span>
            <span className="text-[28px] font-light tracking-[-0.02em] tabular-nums">{size.toLocaleString("en-US")} <span className="text-[14px] text-ink-2">tUSD</span></span>
          </label>
          <input id="size" type="range" min={10} max={max} step={10} value={size} onChange={(e) => setSize(Number(e.target.value))}
            className="mt-4 w-full accent-[var(--settled)]" aria-valuetext={`${size} tUSD, ${fast ? "fast" : "safe"}`} />
          <div className="relative mt-6 h-10">
            <div className="absolute inset-y-3 left-0 rounded-[3px] bg-settled-soft" style={{ width: pct(bondUsd) }} />
            <div className={`absolute inset-y-[18px] left-0 h-1 rounded-[2px] transition-[width,background-color] duration-200 ${fast ? "bg-settled" : "bg-waiting"}`} style={{ width: pct(size) }} />
            <div className="absolute inset-y-0 w-px bg-ink" style={{ left: pct(bondUsd) }}>
              <span className="absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap text-[12px] text-ink-2">free bond {tusd(bond, 0)}</span>
            </div>
          </div>
          <div className={`mt-6 rounded-lg px-4 py-4 ${fast ? "bg-settled-soft" : "bg-waiting-soft"}`} aria-live="polite">
            <div className={`text-[15px] font-semibold ${fast ? "text-settled" : "text-waiting"}`}>{fast ? "Fast: attested in seconds" : `Safe: attested after ${secs(windowS)}`}</div>
            <p className="mt-1 text-[14px] text-ink">
              {fast
                ? `${size.toLocaleString("en-US")} tUSD of the solver's bond is locked for ${secs(windowS)}, then released.`
                : `The order is bigger than the solver's free bond, so Reactive queues the attestation until the fill is final.`}
            </p>
          </div>
          <p className="mt-4 text-[12.5px] text-ink-2">{best ? "Using the reference solver's live free bond on Base Sepolia." : "Using the reference solver's 1,000 tUSD bond."}</p>
        </div>
      </div>
    </section>
  );
}
