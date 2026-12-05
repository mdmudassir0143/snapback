"use client";
import { Check, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSnapshot } from "@/hooks/useSnapshot";
import { secs, short, tusd } from "@/lib/format";
import { CHAIN_NAME, LASNA_ID } from "@/lib/networks";
import { quote } from "@/lib/order";
import type { Order } from "@/lib/scanner";

type Beat = { at: number; title: string; chain: number; tx: string };

function beats(o: Order): Beat[] {
  const t0 = o.open.ts;
  return [
    { at: 0, title: `Opened on ${CHAIN_NAME[o.origin]}`, chain: o.origin, tx: o.open.tx },
    { at: o.fill!.ts - t0, title: `${tusd(quote(o.amountIn))} tUSD delivered on ${CHAIN_NAME[o.dest]}`, chain: o.dest, tx: o.fill!.tx },
    { at: o.react!.ts - t0, title: "Reactive Network checked the fill", chain: LASNA_ID, tx: o.react!.tx },
    { at: o.attest!.ts - t0, title: `Attested on ${CHAIN_NAME[o.origin]}`, chain: o.origin, tx: o.attest!.tx },
    { at: o.finalised!.ts - t0, title: "Solver paid from escrow", chain: o.origin, tx: o.finalised!.tx },
  ];
}

/**
 * The product, live: the latest settled order replayed at its real timings. The clock runs, each step lands when it
 * landed on chain, and the result holds with a Replay control (no endless loop).
 */
export function ProductFrame() {
  const { snap } = useSnapshot();
  const order = useMemo(() => snap?.orders.find((o) => o.finalised && o.fill && o.react && o.attest && o.attest.tier === 1), [snap]);
  const [run, setRun] = useState(0);
  const [clock, setClock] = useState(0);
  const raf = useRef(0);
  const list = order ? beats(order) : [];
  const end = list.length ? list[list.length - 1].at : 0;

  useEffect(() => {
    if (!order) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { setClock(end); return; }
    const t0 = performance.now() + 600; // let the hero settle first
    const tick = (now: number) => {
      const c = Math.max(0, (now - t0) / 1000);
      setClock(Math.min(c, end));
      if (c < end) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [order?.id, run, end]); // eslint-disable-line react-hooks/exhaustive-deps

  const done = order && clock >= end;
  const paidAfterFill = order ? order.finalised!.ts - order.fill!.ts : 0;

  return (
    <div className="relative rounded-[12px] bg-surface/90 ring-1 ring-rule-2 shadow-[0_1px_0_rgb(255_255_255/0.06)_inset,0_40px_100px_-40px_rgb(0_0_0/0.9),0_0_0_1px_rgb(0_0_0/0.4)] backdrop-blur-sm">
      <div className="flex items-center gap-3 border-b border-rule px-5 py-3.5 text-[13px]">
        <span className={`size-2 rounded-full ${done ? "bg-settled" : "animate-[pulse-dot_1.2s_ease-in-out_infinite] bg-waiting"}`} aria-hidden />
        <span className="text-ink-2">Order</span>
        <span className="whitespace-nowrap font-mono text-[12.5px] text-ink">{order ? short(order.id) : "–"}</span>
        {order && <span className="ml-auto hidden text-ink-2 sm:inline">{CHAIN_NAME[order.origin]} <span className="text-ink-3">to</span> {CHAIN_NAME[order.dest]}</span>}
      </div>

      {!order ? (
        <div className="px-6 py-14 text-center">
          <p className="text-[15px] text-ink-2">{snap ? "No settled order on this network yet." : "Reading the chains…"}</p>
          {snap && <Link href="/app/" className="mt-4 inline-block text-[14px] text-settled hover:underline">Send the first one</Link>}
        </div>
      ) : (
        <>
          <div className="flex items-end justify-between gap-4 px-6 pb-3 pt-7">
            <div>
              <div className={`tnum text-[60px] font-[400] leading-none tracking-[-0.045em] transition-colors duration-300 ${done ? "text-settled" : "text-ink"}`}>
                {(done ? paidAfterFill : clock).toFixed(1)}<span className="ml-1 text-[22px] text-ink-3">s</span>
              </div>
              <p className="mt-2.5 text-[13px] text-ink-2">{done ? "from the solver's fill to the solver being paid" : "since the order opened"}</p>
            </div>
            <span className="mb-1 rounded-[4px] bg-settled-soft px-2 py-0.5 text-[12px] font-medium text-settled ring-1 ring-inset ring-settled/30">Fast</span>
          </div>

          <ol className="px-6 pb-5 pt-3">
            {list.map((b, i) => {
              const on = clock >= b.at;
              const next = !on && (i === 0 || clock >= list[i - 1].at);
              return (
                <li key={b.title} className="relative flex items-center gap-3.5 py-[7px]">
                  {i < list.length - 1 && <span aria-hidden className={`absolute left-[9px] top-[26px] h-[calc(100%-12px)] w-px transition-colors duration-500 ${clock >= list[i + 1].at ? "bg-settled/60" : "bg-rule-2"}`} />}
                  <span aria-hidden className={`relative grid size-[19px] shrink-0 place-items-center rounded-full transition-[background-color,box-shadow] duration-300 ${
                    on ? "bg-settled text-on-settled" : next ? "ring-1 ring-waiting/70" : "ring-1 ring-rule-2"}`}>
                    {on ? <Check className="size-3" strokeWidth={3} /> : next ? <span className="size-1.5 animate-[pulse-dot_1.2s_ease-in-out_infinite] rounded-full bg-waiting" /> : null}
                  </span>
                  <span className={`flex-1 text-[14px] transition-colors duration-300 ${on ? "text-ink" : "text-ink-3"}`}>{b.title}</span>
                  <span className={`hidden font-mono text-[11.5px] transition-opacity duration-300 sm:inline ${on ? "text-ink-3 opacity-100" : "opacity-0"}`}>{short(b.tx)}</span>
                  <span className={`w-12 text-right font-mono text-[12px] transition-opacity duration-300 ${on ? "text-ink-2 opacity-100" : "opacity-0"}`}>{i === 0 ? "0.0s" : `+${b.at.toFixed(0)}s`}</span>
                </li>
              );
            })}
          </ol>

          <div className="flex items-center justify-between border-t border-rule px-6 py-3.5 text-[12.5px] text-ink-2">
            <span>Replaying the latest settlement, at its real timings</span>
            <button onClick={() => setRun((r) => r + 1)} disabled={!done}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-ink transition-[opacity,transform] duration-150 hover:bg-surface-2 active:scale-[0.97] disabled:opacity-0">
              <RotateCcw className="size-3.5" /> Replay
            </button>
          </div>
        </>
      )}
    </div>
  );
}
