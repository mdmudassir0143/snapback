"use client";
import { Check, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { Button } from "@/components/ui/Button";
import { escrowAbi } from "@/generated/abis";
import { useNetwork } from "@/hooks/useNetwork";
import { useSnapshot } from "@/hooks/useSnapshot";
import { useTx } from "@/hooks/useTx";
import { secs, short, tusd } from "@/lib/format";
import { CHAIN_NAME, LASNA_ID } from "@/lib/networks";
import { quote, trackerSteps, type StepKey } from "@/lib/order";
import type { Order } from "@/lib/scanner";

const NO_SOLVER_AFTER_S = 20;

function useNow(ms = 250) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

function copy(o: Order | undefined, key: StepKey, done: boolean): { title: string; where?: number } {
  const origin = o ? CHAIN_NAME[o.origin] : "the origin chain";
  const dest = o ? CHAIN_NAME[o.dest] : "the destination";
  switch (key) {
    case "open": return { title: done ? `Opened on ${origin}` : "Opening", where: o?.origin };
    case "fill": return { title: done ? `Solver delivered ${o ? tusd(quote(o.amountIn)) : ""} tUSD on ${dest}` : "Waiting for a solver to fill", where: o?.dest };
    case "react": return { title: done ? "Reactive Network checked the fill" : "Reactive Network checks the fill", where: LASNA_ID };
    case "attest": return { title: done ? `Attested on ${origin}` : o?.react?.queued ? "Waiting out the safety window" : "Attestation on its way", where: o?.origin };
    case "paid": return { title: done ? "Solver paid from escrow" : "Solver claims payment", where: o?.origin };
  }
}

/** Live view of one order: a clock that stops when the solver is paid, and each step as it lands on chain. */
export function OrderTracker({ orderId, onFillYourself }: { orderId: Hex; onFillYourself: (id: Hex) => void }) {
  const { net } = useNetwork();
  const { snap } = useSnapshot();
  const { address } = useAccount();
  const config = useConfig();
  const tx = useTx();
  const now = useNow();
  const o = snap?.orders.find((x) => x.id.toLowerCase() === orderId.toLowerCase());
  const steps = trackerSteps(o);
  const paid = !!o?.finalised;
  const nowS = now / 1000;
  const tier = o?.attest?.tier ?? (o?.react ? (o.react.queued ? 2 : 1) : undefined);

  // The clock: open → now while running; once paid it freezes at fill → paid, the number Snapback is about.
  // Refunded or expired orders freeze too, at the refund or at expiry.
  const big = paid && o?.fill ? o.finalised!.ts - o.fill.ts
    : o?.refunded ? o.refunded.ts - o.open.ts
    : o && !o.fill && nowS > o.expires ? o.expires - o.open.ts
    : o ? Math.max(0, nowS - o.open.ts) : 0;
  const unfilledFor = o && !o.fill ? nowS - o.open.ts : 0;
  const expired = o && !o.fill && nowS > o.expires;
  const windowLeft = o?.react?.queued && snap?.reactive ? o.react.ts + snap.reactive.safetyWindow(o.dest) - nowS : undefined;

  const refund = async () => {
    if (!o?.order) return;
    await tx.run({ pending: "Refunding order", done: "Refunded to you" }, o.origin, async () => {
      const hash = await writeContract(config, { address: net!.side(o.origin).escrow, abi: escrowAbi, functionName: "refund", args: [o.order as any], chainId: o.origin });
      return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId: o.origin }) };
    });
  };

  return (
    <section aria-labelledby="tracker-title" aria-live="polite" className="rounded-xl border border-rule bg-surface">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-rule px-5 py-4">
        <h2 id="tracker-title" className="text-[15px] font-semibold">Order <span className="font-mono text-[13px] font-normal text-ink-2">{short(orderId)}</span></h2>
        {tier && <TierBadge tier={tier} />}
        {o && <span className="ml-auto text-[13px] text-ink-2">{CHAIN_NAME[o.origin]} to {CHAIN_NAME[o.dest]}</span>}
      </div>

      <div className="px-5 pb-2 pt-6">
        <div className={`text-[56px] font-light leading-none tracking-[-0.04em] tabular-nums ${paid ? "text-settled" : ""}`}>{o ? secs(big) : "–"}</div>
        <p className="mt-2 text-[14px] text-ink-2">
          {!o ? "Looking for your order on chain…"
            : paid ? "from the solver's fill to the solver being paid"
            : o.refunded ? "Refunded: your tUSD is back in your wallet"
            : expired ? "Expired without a fill"
            : "since you opened the order"}
        </p>
      </div>

      <ol className="relative px-5 py-4">
        {steps.map((s, i) => {
          const c = copy(o, s.key, s.state === "done");
          const prev = i > 0 ? steps[i - 1].at : undefined;
          const delta = s.at !== undefined && prev !== undefined ? s.at - prev : undefined;
          const url = s.tx && s.chainId ? net?.txUrl(s.chainId, s.tx) : undefined;
          return (
            <li key={s.key} className="relative flex gap-4 pb-5 last:pb-0">
              {i < steps.length - 1 && <span aria-hidden className={`absolute left-[11px] top-6 h-[calc(100%-18px)] w-px ${s.state === "done" ? "bg-settled" : "bg-rule"}`} />}
              <span aria-hidden className={`relative mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border ${
                s.state === "done" ? "border-settled bg-settled text-on-settled" : s.state === "active" ? "border-waiting bg-waiting-soft" : "border-rule bg-surface"}`}>
                {s.state === "done" ? <Check className="size-3.5" strokeWidth={3} /> : s.state === "active" ? <span className="size-2 animate-[pulse-dot_1.2s_ease-in-out_infinite] rounded-full bg-waiting" /> : null}
              </span>
              <div className="min-w-0 flex-1">
                <div className={`text-[14.5px] ${s.state === "todo" ? "text-ink-2" : ""} ${s.state === "done" ? "font-medium" : ""}`}>{c.title}</div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 text-[12.5px] text-ink-2">
                  {c.where && <span>{CHAIN_NAME[c.where]}</span>}
                  {s.tx && (url ? <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono hover:text-ink">{short(s.tx)}<ExternalLink className="size-3" /></a>
                    : <span className="font-mono" title={s.tx}>{short(s.tx)}</span>)}
                  {s.key === "attest" && s.state === "active" && windowLeft !== undefined && windowLeft > 0 && <span className="text-waiting">{secs(windowLeft)} left in the window</span>}
                </div>
              </div>
              {delta !== undefined && i > 0 && <span className="shrink-0 pt-0.5 text-[13px] tabular-nums text-ink-2">+{secs(delta)}</span>}
            </li>
          );
        })}
      </ol>

      {o && !o.fill && !expired && unfilledFor > NO_SOLVER_AFTER_S && (
        <div className="mx-5 mb-5 rounded-lg border border-waiting/40 bg-waiting-soft px-4 py-3 text-[14px]">
          No solver has picked this up yet. The reference solver may be paused.
          <Button variant="secondary" size="sm" className="mt-2.5 w-full" onClick={() => onFillYourself(o.id)}>Fill it yourself</Button>
        </div>
      )}
      {expired && !o?.refunded && (
        <div className="mx-5 mb-5 rounded-lg border border-rule px-4 py-3 text-[14px]">
          {o?.refundRequested ? "Snapback sent your refund automatically. It lands within a few blocks."
            : "Nobody filled this order before it expired. Snapback refunds it automatically within a few minutes, or you can now."}
          {!o?.refundRequested && address && (
            <Button variant="secondary" size="sm" className="mt-2.5 w-full" onClick={refund} busy={tx.busy}>Refund now</Button>
          )}
        </div>
      )}
    </section>
  );
}

export function TierBadge({ tier }: { tier: number }) {
  return tier === 1 ? (
    <span className="rounded-[4px] bg-settled-soft px-1.5 py-px text-[11.5px] font-medium text-settled ring-1 ring-inset ring-settled/30">Fast</span>
  ) : (
    <span className="rounded-[4px] bg-waiting-soft px-1.5 py-px text-[11.5px] font-medium text-waiting ring-1 ring-inset ring-waiting/30">Safe</span>
  );
}
