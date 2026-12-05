"use client";
import { useState } from "react";
import type { Hex } from "viem";
import { useAccount } from "wagmi";
import { OrderList } from "@/components/activity/OrderList";
import { useNetwork } from "@/hooks/useNetwork";
import { useSnapshot } from "@/hooks/useSnapshot";
import { eth } from "@/lib/format";
import { CHAIN_NAME, LASNA_ID } from "@/lib/networks";

/** Everything Snapback is doing right now, read straight from the three chains. */
export function Activity({ onPick }: { onPick: (id: Hex) => void }) {
  const { net } = useNetwork();
  const { snap } = useSnapshot();
  const { address } = useAccount();
  const [mine, setMine] = useState(false);
  if (!snap) return <p className="text-[14px] text-ink-2">Reading Base, Unichain and Lasna…</p>;
  const orders = mine && address ? snap.orders.filter((o) => o.user.toLowerCase() === address.toLowerCase()) : snap.orders;
  const r = snap.reactive;
  return (
    <div className="grid gap-10">
      {snap.error && <p role="alert" className="rounded-lg border border-error/40 px-4 py-3 text-[14px] text-error">Could not read every chain: {snap.error}. Retrying every {net!.pollMs / 1000} s.</p>}
      <section aria-label="Chains" className="grid border-y border-rule sm:grid-cols-3">
        {snap.chains.map((c, i) => {
          const lasna = c.chainId === LASNA_ID;
          const url = net!.addressUrl(c.chainId, c.holder);
          return (
            <div key={c.chainId} className={`py-4 ${i > 0 ? "border-t border-rule sm:border-l sm:border-t-0 sm:pl-6" : ""} sm:pr-6`}>
              <h3 className="flex items-center gap-2 text-[14.5px] font-semibold">
                <span className={`size-2 rounded-full ${c.ok ? "bg-settled" : "bg-error"}`} aria-hidden />
                {CHAIN_NAME[c.chainId]}
                <span className="text-[12.5px] font-normal text-ink-2">{lasna ? "runs SnapbackReactive" : "origin and destination"}</span>
              </h3>
              <dl className="mt-2.5 grid grid-cols-[1fr_auto] gap-y-1 text-[13.5px]">
                <dt className="text-ink-2">Block</dt><dd className="text-right tabular-nums">{c.ok ? c.head.toLocaleString("en-US") : "unreachable"}</dd>
                <dt className="text-ink-2">{lasna ? "Reactive gas balance" : "Callback fund"}</dt>
                <dd className="text-right tabular-nums">{url ? <a href={url} target="_blank" rel="noreferrer" className="hover:underline">{eth(c.balance)}</a> : eth(c.balance)} {lasna ? "lREACT" : "ETH"}</dd>
                {lasna && r && <>
                  <dt className="text-ink-2">Safe queue</dt><dd className="text-right">{r.cronActive ? `${r.queued} waiting` : "empty"}</dd>
                  <dt className="text-ink-2">Refund checks</dt><dd className="text-right">{r.refundCronActive ? `${r.pendingRefunds} scheduled` : "none pending"}</dd>
                </>}
              </dl>
            </div>
          );
        })}
      </section>

      <section aria-labelledby="all-title">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 id="all-title" className="text-[20px] font-semibold tracking-[-0.01em]">Orders</h2>
          {address && (
            <label className="inline-flex items-center gap-2 text-[13.5px] text-ink-2">
              <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="accent-[var(--settled)]" /> Only mine
            </label>
          )}
        </div>
        <OrderList orders={orders.slice(0, 100)} onPick={onPick} empty={mine ? "You haven't opened any orders on this network yet." : "No orders yet. Open one from the Send tab."} />
      </section>
    </div>
  );
}
