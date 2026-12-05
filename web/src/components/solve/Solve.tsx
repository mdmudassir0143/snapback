"use client";
import { useEffect, useRef, useState } from "react";
import { maxUint256, pad, type Address, type Hex } from "viem";
import { useAccount, useConfig, useReadContracts } from "wagmi";
import { readContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { Button } from "@/components/ui/Button";
import { escrowAbi, outputAbi, tokenAbi, vaultAbi } from "@/generated/abis";
import { useNetwork } from "@/hooks/useNetwork";
import { useSnapshot } from "@/hooks/useSnapshot";
import { useTx } from "@/hooks/useTx";
import { parseTusd, secs, short, tusd } from "@/lib/format";
import { CHAIN_NAME, type Side } from "@/lib/networks";
import type { Order } from "@/lib/scanner";

const id32 = (a: Address) => pad(a, { size: 32 }).toLowerCase() as Hex;

/** Mint (if short), approve (if needed), then `final`: the three-prompt pattern every solver action shares. */
function useFunded() {
  const config = useConfig();
  const tx = useTx();
  async function ensure(account: Address, chainId: number, token: Address, spender: Address, amount: bigint) {
    const [bal, allowance] = await Promise.all([
      readContract(config, { address: token, abi: tokenAbi, functionName: "balanceOf", args: [account], chainId }) as Promise<bigint>,
      readContract(config, { address: token, abi: tokenAbi, functionName: "allowance", args: [account, spender], chainId }) as Promise<bigint>,
    ]);
    if (bal < amount) {
      const ok = await tx.run({ pending: "Minting test tUSD", done: "Test tUSD received" }, chainId, async () => {
        const hash = await writeContract(config, { address: token, abi: tokenAbi, functionName: "mint", args: [account, amount - bal], chainId });
        return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId }) };
      });
      if (!ok) return false;
    }
    if (allowance < amount) {
      const ok = await tx.run({ pending: "Approving tUSD", done: "tUSD approved" }, chainId, async () => {
        const hash = await writeContract(config, { address: token, abi: tokenAbi, functionName: "approve", args: [spender, maxUint256], chainId });
        return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId }) };
      });
      if (!ok) return false;
    }
    return true;
  }
  return { ensure, tx, config };
}

export function Solve({ focus, onFocusDone }: { focus?: Hex; onFocusDone: () => void }) {
  const { net } = useNetwork();
  const { address } = useAccount();
  if (!net) return null;
  return (
    <div className="grid gap-10">
      <section aria-labelledby="orders-title">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="orders-title" className="text-[20px] font-semibold tracking-[-0.01em]">Orders to fill</h2>
          <p className="text-[13px] text-ink-2">
            {net.name === "local" ? "The reference solver fills most orders in a second. Pause it with touch .devnet/solver.paused to fill one yourself."
              : "The reference solver usually fills first; anything it leaves is yours."}
          </p>
        </div>
        <OpenOrders focus={focus} onFocusDone={onFocusDone} />
      </section>
      <section aria-labelledby="bond-title">
        <h2 id="bond-title" className="text-[20px] font-semibold tracking-[-0.01em]">Your bond</h2>
        <p className="mt-1 max-w-prose text-[14px] text-ink-2">
          A bond on the chain you get paid on lets Reactive attest your fills immediately (Fast). Without one, fills wait
          out the safety window first (Safe).
        </p>
        {address ? (
          <div className="mt-5 grid gap-5 lg:grid-cols-2">{net.sides.map((s) => <BondPanel key={s.key} side={s} account={address} />)}</div>
        ) : <p className="mt-5 text-[14px] text-ink-2">Connect a wallet to manage a bond.</p>}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- orders

function OpenOrders({ focus, onFocusDone }: { focus?: Hex; onFocusDone: () => void }) {
  const { snap } = useSnapshot();
  const { address } = useAccount();
  const now = Math.floor(Date.now() / 1000);
  const focusRef = useRef<HTMLLIElement>(null);
  useEffect(() => { focusRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [focus, snap?.updatedAt]);
  if (!snap) return <p className="mt-4 text-[14px] text-ink-2">Reading orders…</p>;
  const mineId = address ? id32(address) : undefined;
  const open = snap.orders.filter((o) => !o.fill && o.order && o.order.fillDeadline > now && !o.refundRequested && !o.refunded);
  const claim = mineId ? snap.orders.filter((o) => o.fill && !o.finalised && o.fill.solver.toLowerCase() === mineId) : [];
  if (!open.length && !claim.length) {
    return <p className="mt-4 rounded-xl border border-dashed border-rule px-5 py-6 text-[14px] text-ink-2">No open orders right now. Open one from the Send tab and come back.</p>;
  }
  return (
    <ul className="mt-4 grid gap-2.5">
      {claim.map((o) => <li key={o.id}><OrderRow o={o} mode="claim" /></li>)}
      {open.map((o) => (
        <li key={o.id} ref={o.id.toLowerCase() === focus?.toLowerCase() ? focusRef : undefined}>
          <OrderRow o={o} mode="fill" highlight={o.id.toLowerCase() === focus?.toLowerCase()} onDone={onFocusDone} />
        </li>
      ))}
    </ul>
  );
}

function OrderRow({ o, mode, highlight, onDone }: { o: Order; mode: "fill" | "claim"; highlight?: boolean; onDone?: () => void }) {
  const { net } = useNetwork();
  const { address } = useAccount();
  const { ensure, tx, config } = useFunded();
  const [step, setStep] = useState<string>();
  const out = o.order!.outputs[0];
  const dest = net!.side(o.dest);
  const origin = net!.side(o.origin);

  const fill = async () => {
    if (!address) return;
    setStep("funding");
    if (!(await ensure(address, o.dest, dest.token, dest.outputSettler, out.amount))) return setStep(undefined);
    setStep("filling");
    await tx.run({ pending: `Filling on ${CHAIN_NAME[o.dest]}`, done: "Filled: Reactive is attesting it" }, o.dest, async () => {
      const hash = await writeContract(config, { address: dest.outputSettler, abi: outputAbi, functionName: "fill", args: [o.id, out as any, o.order!.fillDeadline, id32(address)], chainId: o.dest });
      return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId: o.dest }) };
    });
    setStep(undefined);
    onDone?.();
  };

  const finalise = async () => {
    if (!address || !o.fill) return;
    await tx.run({ pending: "Claiming payment", done: "Paid from escrow" }, o.origin, async () => {
      const hash = await writeContract(config, {
        address: origin.escrow, abi: escrowAbi, functionName: "finalise",
        args: [o.order as any, [{ timestamp: o.fill!.ts, solver: id32(address) }], id32(address), "0x"], chainId: o.origin,
      });
      return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId: o.origin }) };
    });
  };

  const left = o.order!.fillDeadline - Math.floor(Date.now() / 1000);
  return (
    <div className={`grid gap-3 rounded-xl border bg-surface px-5 py-4 sm:grid-cols-[1fr_auto] sm:items-center ${highlight ? "border-settled" : "border-rule"}`}>
      <div>
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-[15px] font-medium">Deliver {tusd(out.amount)} tUSD on {CHAIN_NAME[o.dest]}</span>
          <span className="text-[14px] text-ink-2">earn {tusd(o.amountIn)} tUSD on {CHAIN_NAME[o.origin]}</span>
        </div>
        <div className="mt-1 flex flex-wrap gap-x-3 text-[12.5px] text-ink-2">
          <span className="font-mono">{short(o.id)}</span>
          {mode === "fill" ? <span>{secs(left)} left to fill</span>
            : o.attest ? <span className="text-settled">Attested {o.attest.tier === 1 ? "Fast" : "Safe"}: ready to claim</span>
            : <span className="text-waiting">{o.react?.queued ? "In the safety window" : "Waiting for Reactive's attestation"}</span>}
        </div>
      </div>
      {mode === "fill" ? (
        <Button onClick={fill} busy={tx.busy} disabled={!address}>{!address ? "Connect to fill" : step === "funding" && tx.busy ? `${tx.label}…` : tx.busy ? "Confirm in your wallet…" : "Fill order"}</Button>
      ) : (
        <Button onClick={finalise} busy={tx.busy} disabled={!o.attest}>{tx.busy ? "Confirm in your wallet…" : "Claim payment"}</Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- bond

function BondPanel({ side, account }: { side: Side; account: Address }) {
  const { snap } = useSnapshot();
  const { ensure, tx, config } = useFunded();
  const [input, setInput] = useState("1000");
  const chainId = side.chain.id;
  const amount = parseTusd(input);
  const reads = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: side.vault, abi: vaultAbi, functionName: "bondOf", args: [account], chainId },
      { address: side.vault, abi: vaultAbi, functionName: "pendingWithdrawOf", args: [account], chainId },
    ],
  });
  const [bond = 0n, pending = 0n] = (reads.data ?? []) as [bigint?, bigint?];
  const mirror = snap?.solvers.find((s) => s.origin === chainId && s.id.toLowerCase() === id32(account));
  const locked = mirror?.exposure ?? 0n;
  const free = mirror?.credit ?? 0n;
  const requests = (snap?.withdrawals ?? []).filter((w) => w.origin === chainId && w.solver.toLowerCase() === id32(account) && !w.withdrawn);
  const canRequest = amount !== undefined && amount <= bond - pending;

  const deposit = async () => {
    if (!amount) return;
    if (!(await ensure(account, chainId, side.token, side.vault, amount))) return;
    await tx.run({ pending: "Depositing bond", done: "Bond deposited: Reactive mirrors it within seconds" }, chainId, async () => {
      const hash = await writeContract(config, { address: side.vault, abi: vaultAbi, functionName: "deposit", args: [amount], chainId });
      return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId }) };
    });
    reads.refetch();
  };
  const request = async () => {
    if (!amount) return;
    await tx.run({ pending: "Requesting withdrawal", done: "Requested: Reactive approves it once your bond covers open fills" }, chainId, async () => {
      const hash = await writeContract(config, { address: side.vault, abi: vaultAbi, functionName: "requestWithdraw", args: [amount], chainId });
      return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId }) };
    });
    reads.refetch();
  };
  const withdraw = async (requestId: bigint) => {
    await tx.run({ pending: "Withdrawing", done: "Bond withdrawn" }, chainId, async () => {
      const hash = await writeContract(config, { address: side.vault, abi: vaultAbi, functionName: "withdraw", args: [requestId], chainId });
      return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId }) };
    });
    reads.refetch();
  };

  const total = bond > 0n ? bond : 1n;
  const pct = (x: bigint) => `${Number((x * 10000n) / total) / 100}%`;
  return (
    <div className="rounded-xl border border-rule bg-surface p-5">
      <div className="flex items-baseline justify-between">
        <h3 className="text-[15px] font-semibold">{CHAIN_NAME[chainId]}</h3>
        <span className="text-[22px] font-light tracking-[-0.02em] tabular-nums">{tusd(bond)} <span className="text-[13px] text-ink-2">tUSD</span></span>
      </div>
      <div className="mt-4 flex h-2.5 gap-0.5 overflow-hidden rounded-[3px] bg-paper" role="img" aria-label={`locked ${tusd(locked)}, withdrawing ${tusd(pending)}, free ${tusd(free)}`}>
        <span className="h-full bg-waiting" style={{ width: pct(locked) }} />
        <span className="h-full bg-[repeating-linear-gradient(45deg,var(--ink-2)_0_2px,transparent_2px_5px)]" style={{ width: pct(pending) }} />
        <span className="h-full bg-settled" style={{ width: pct(free) }} />
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-[13px]">
        <div><dt className="flex items-center gap-1.5 text-ink-2"><i className="size-2 rounded-[2px] bg-waiting" />Locked</dt><dd className="tabular-nums">{tusd(locked)}</dd></div>
        <div><dt className="flex items-center gap-1.5 text-ink-2"><i className="size-2 rounded-[2px] bg-[repeating-linear-gradient(45deg,var(--ink-2)_0_1px,transparent_1px_3px)]" />Withdrawing</dt><dd className="tabular-nums">{tusd(pending)}</dd></div>
        <div><dt className="flex items-center gap-1.5 text-ink-2"><i className="size-2 rounded-[2px] bg-settled" />Free for Fast</dt><dd className="tabular-nums">{tusd(free)}</dd></div>
      </dl>

      <div className="mt-5 flex items-end gap-2">
        <label className="flex-1">
          <span className="text-[12.5px] text-ink-2">Amount</span>
          <input inputMode="decimal" value={input} onChange={(e) => setInput(e.target.value)} aria-invalid={amount === undefined}
            className="mt-1 h-10 w-full rounded-md border border-rule bg-paper px-3 tabular-nums outline-none focus:border-settled" />
        </label>
        <Button variant="secondary" onClick={deposit} disabled={!amount} busy={tx.busy}>Deposit</Button>
        <Button variant="secondary" onClick={request} disabled={!canRequest || tx.busy} title={canRequest ? undefined : "More than your bond minus pending withdrawals"}>Withdraw</Button>
      </div>
      {tx.busy && <p className="mt-2 text-[12.5px] text-ink-2">{tx.phase === "wallet" ? "Confirm in your wallet…" : `${tx.label ?? ""}…`}</p>}

      {requests.length > 0 && (
        <ul className="mt-4 grid gap-2 border-t border-rule pt-4 text-[13.5px]">
          {requests.map((w) => (
            <li key={String(w.requestId)} className="flex items-center justify-between gap-3">
              <span>Withdrawal of {tusd(w.amount)} tUSD</span>
              {w.approved ? <Button size="sm" onClick={() => withdraw(w.requestId)} disabled={tx.busy}>Collect</Button>
                : <span className="text-waiting">Waiting for Reactive’s approval</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
