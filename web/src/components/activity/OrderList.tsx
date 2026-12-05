"use client";
import type { Hex } from "viem";
import { TierBadge } from "@/components/send/OrderTracker";
import { secs, short, tusd } from "@/lib/format";
import { CHAIN_SHORT } from "@/lib/networks";
import { status, type Order, type Status } from "@/lib/scanner";

const STATUS: Record<Status, { text: string; tone: string }> = {
  open: { text: "Waiting for a solver", tone: "text-ink-2" },
  filled: { text: "Filled", tone: "text-ink" },
  queued: { text: "In safety window", tone: "text-waiting" },
  attested: { text: "Attested", tone: "text-ink" },
  paid: { text: "Solver paid", tone: "text-settled" },
  refunding: { text: "Refund sent", tone: "text-waiting" },
  refunded: { text: "Refunded", tone: "text-settled" },
};

/** Fill → react → attest → paid as one bar on a shared scale; waiting (SAFE window) is amber, the rest green. */
function Legs({ o, scale }: { o: Order; scale: number }) {
  if (!o.fill) return <span className="text-[13px] text-ink-2">{o.refunded || o.refundRequested ? "never filled" : "–"}</span>;
  const pts = [o.fill.ts, o.react?.ts, o.attest?.ts, o.finalised?.ts];
  const segs: { d: number; tone: string; label: string }[] = [];
  const labels = ["Reactive sees the fill", o.react?.queued ? "Safety window, then attestation" : "Attestation lands", "Solver claims payment"];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i] === undefined || pts[i - 1] === undefined) break;
    const d = Math.max(0, pts[i]! - pts[i - 1]!);
    const waiting = i === 2 && o.react?.queued;
    segs.push({ d, tone: waiting ? "bg-waiting" : i === 1 ? "bg-settled" : i === 2 ? "bg-settled/70" : "bg-settled/45", label: labels[i - 1] });
  }
  const total = segs.reduce((t, s) => t + s.d, 0);
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-2 flex-1 gap-0.5" role="img" aria-label={segs.map((s) => `${s.label} ${secs(s.d)}`).join(", ")}>
        {segs.map((s, i) => (
          <span key={i} title={`${s.label}: ${secs(s.d)}`}
            className={`block h-full rounded-[2px] ${s.tone}`} style={{ width: `${(Math.max(Math.min(s.d, scale), scale * 0.02) / scale) * 100}%` }} />
        ))}
      </div>
      <span className="w-14 shrink-0 text-right text-[13px] tabular-nums">{secs(total)}{total > scale ? "+" : ""}</span>
    </div>
  );
}

export function OrderList({ orders, onPick, current, empty }: { orders: Order[]; onPick?: (id: Hex) => void; current?: Hex; empty?: string }) {
  if (!orders.length) return empty ? <p className="py-6 text-[14px] text-ink-2">{empty}</p> : null;
  const fast = orders.filter((o) => o.fill && o.finalised && !o.react?.queued).map((o) => o.finalised!.ts - o.fill!.ts);
  const scale = Math.max(8, ...fast.map((x) => x + 2));
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-[14px]">
        <thead>
          <tr className="text-left text-[12.5px] text-ink-2">
            <th className="pb-2 pr-3 font-normal">Order</th>
            <th className="pb-2 pr-3 font-normal">Route</th>
            <th className="pb-2 pr-3 text-right font-normal">tUSD</th>
            <th className="pb-2 pr-3 font-normal">Status</th>
            <th className="w-[38%] pb-2 font-normal">Fill to solver paid</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => {
            const st = STATUS[status(o)];
            const tier = o.attest?.tier ?? (o.react ? (o.react.queued ? 2 : 1) : undefined);
            const active = current?.toLowerCase() === o.id.toLowerCase();
            return (
              <tr key={o.id} onClick={() => onPick?.(o.id)}
                className={`border-t border-rule ${onPick ? "cursor-pointer hover:bg-paper" : ""} ${active ? "bg-paper" : ""}`}>
                <td className="py-3 pr-3">
                  {onPick ? <button className="font-mono text-[12.5px] text-settled hover:underline">{short(o.id)}</button> : <span className="font-mono text-[12.5px]">{short(o.id)}</span>}
                </td>
                <td className="whitespace-nowrap py-3 pr-3">{CHAIN_SHORT[o.origin]} to {CHAIN_SHORT[o.dest]}</td>
                <td className="py-3 pr-3 text-right tabular-nums">{tusd(o.amountIn)}</td>
                <td className="whitespace-nowrap py-3 pr-3"><span className="inline-flex items-center gap-2">{tier && <TierBadge tier={tier} />}<span className={st.tone}>{st.text}</span></span></td>
                <td className="py-3"><Legs o={o} scale={scale} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
