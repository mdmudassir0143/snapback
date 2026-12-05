"use client";
import { ArrowDownUp, ExternalLink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { decodeEventLog, encodeFunctionData, maxUint256, type Address, type Hex, type TransactionReceipt } from "viem";
import { useAccount, useBalance, useConfig, useReadContracts } from "wagmi";
import { getCapabilities, sendCalls, waitForCallsStatus, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { Button } from "@/components/ui/Button";
import { escrowAbi, tokenAbi } from "@/generated/abis";
import { useNetwork } from "@/hooks/useNetwork";
import { useTx } from "@/hooks/useTx";
import { parseTusd, tusd } from "@/lib/format";
import { CHAIN_NAME, FAUCETS, route, type Direction } from "@/lib/networks";
import { buildOrder, quote } from "@/lib/order";

const PRESETS = ["10", "100", "500"];

/** The orderId from an escrow `Open` log in a receipt. */
function openedOrderId(receipts: readonly TransactionReceipt[] | readonly { logs: readonly { data: Hex; topics: readonly Hex[] }[] }[], escrow: Address): Hex | undefined {
  for (const r of receipts) {
    for (const l of r.logs as readonly { address?: string; data: Hex; topics: readonly Hex[] }[]) {
      if (l.address && l.address.toLowerCase() !== escrow.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: escrowAbi, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
        if (ev.eventName === "Open") return (ev.args as { orderId: Hex }).orderId;
      } catch { /* not an escrow event */ }
    }
  }
  return undefined;
}

/** A batch or transaction that landed without an escrow `Open` did not open an order: fail loudly, not "opened". */
function mustOpen(id: Hex | undefined): Hex {
  if (!id) throw new Error("The transaction landed but no order was opened");
  return id;
}

export function SendPanel({ onOpened }: { onOpened: (orderId: Hex) => void }) {
  const { net } = useNetwork();
  const config = useConfig();
  const { address, chainId, connector } = useAccount();
  const [dir, setDir] = useState<Direction>("base-uni");
  const [input, setInput] = useState("10");
  const [batch, setBatch] = useState(false);
  const tx = useTx();
  const { origin, dest } = route(net!, dir);
  const amount = parseTusd(input);

  const reads = useReadContracts({
    allowFailure: false,
    query: { enabled: !!address },
    contracts: address ? [
      { address: origin.token, abi: tokenAbi, functionName: "balanceOf", args: [address], chainId: origin.chain.id },
      { address: origin.token, abi: tokenAbi, functionName: "allowance", args: [address, origin.escrow], chainId: origin.chain.id },
    ] : [],
  });
  const [balance, allowance] = (reads.data ?? []) as [bigint?, bigint?];
  const gas = useBalance({ address, chainId: origin.chain.id, query: { enabled: !!address } });

  // Smart wallets that support atomic batches get approve + open in one confirmation (EIP-5792).
  useEffect(() => {
    let live = true;
    setBatch(false);
    if (!address) return;
    getCapabilities(config, { account: address, chainId: origin.chain.id })
      .then((c: any) => live && setBatch(["supported", "ready"].includes(c?.atomic?.status)))
      .catch(() => {});
    return () => { live = false; };
  }, [config, address, origin.chain.id, connector?.uid]);

  const needsMint = amount !== undefined && balance !== undefined && balance < amount;
  const needsApprove = amount !== undefined && allowance !== undefined && allowance < amount;
  const noGas = net!.name === "testnet" && gas.data !== undefined && gas.data.value === 0n;

  type Action = { label: string; hint?: string; disabled?: string; run?: () => Promise<void> };
  const action: Action = useMemo(() => {
    if (!address) return { label: "Connect a wallet to send", disabled: "Use the button in the top right." };
    if (amount === undefined) return { label: "Enter an amount", disabled: "Amounts are in tUSD, the test dollar on both chains." };
    if (noGas) return { label: `Get ${CHAIN_NAME[origin.chain.id]} ETH for gas`, disabled: "Your wallet has no ETH on this chain to pay for gas." };
    if (reads.isError) {
      return { label: "Try again", hint: `Couldn't read your balance on ${CHAIN_NAME[origin.chain.id]}. The RPC may be down.`, run: async () => { await reads.refetch(); } };
    }
    if (balance === undefined || allowance === undefined) return { label: "Reading balances…", disabled: " " };
    const switching = chainId !== origin.chain.id ? `Your wallet will switch to ${CHAIN_NAME[origin.chain.id]}.` : undefined;
    if (needsMint) {
      return {
        label: `Get ${tusd(amount - balance)} test tUSD`, hint: switching ?? "tUSD is a free test token. Anyone can mint it.",
        run: async () => {
          await tx.run({ pending: "Minting test tUSD", done: "Test tUSD received" }, origin.chain.id, async () => {
            const hash = await writeContract(config, { address: origin.token, abi: tokenAbi, functionName: "mint", args: [address, amount - balance], chainId: origin.chain.id });
            return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId: origin.chain.id }) };
          });
          reads.refetch();
        },
      };
    }
    const open = async () => {
      const order = buildOrder({ user: address, origin, dest, reactive: net!.reactive, amountIn: amount, now: Math.floor(Date.now() / 1000), nonce: BigInt(Date.now()) });
      const id = await tx.run({ pending: "Opening order", done: "Order opened" }, origin.chain.id, async () => {
        if (batch && needsApprove) {
          const { id } = await sendCalls(config, {
            chainId: origin.chain.id,
            calls: [
              { to: origin.token, data: encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [origin.escrow, amount] }) },
              { to: origin.escrow, data: encodeFunctionData({ abi: escrowAbi, functionName: "open", args: [order] }) },
            ],
          });
          return { wait: async () => mustOpen(openedOrderId((await waitForCallsStatus(config, { id })).receipts ?? [], origin.escrow)) };
        }
        const hash = await writeContract(config, { address: origin.escrow, abi: escrowAbi, functionName: "open", args: [order], chainId: origin.chain.id });
        return { hash, wait: async () => mustOpen(openedOrderId([await waitForTransactionReceipt(config, { hash, chainId: origin.chain.id })], origin.escrow)) };
      });
      if (id) onOpened(id);
      reads.refetch();
    };
    if (needsApprove && !batch) {
      return {
        label: "Approve tUSD", hint: switching ?? "Lets the OIF escrow hold your tUSD until the order settles. Then you open it.",
        run: async () => {
          await tx.run({ pending: "Approving tUSD", done: "tUSD approved" }, origin.chain.id, async () => {
            const hash = await writeContract(config, { address: origin.token, abi: tokenAbi, functionName: "approve", args: [origin.escrow, maxUint256], chainId: origin.chain.id });
            return { hash, wait: () => waitForTransactionReceipt(config, { hash, chainId: origin.chain.id }) };
          });
          reads.refetch();
        },
      };
    }
    return {
      label: "Open order",
      hint: switching ?? (batch && needsApprove ? "Approve and open in one confirmation." : `Your ${tusd(amount)} tUSD goes into escrow on ${CHAIN_NAME[origin.chain.id]}.`),
      run: open,
    };
  }, [address, amount, noGas, balance, allowance, needsMint, needsApprove, batch, chainId, origin, dest, net, config, tx, reads, onOpened]);

  return (
    <section aria-labelledby="send-title" className="rounded-xl border border-rule bg-surface">
      <div className="flex items-baseline justify-between px-5 pt-5">
        <h2 id="send-title" className="text-[17px] font-semibold tracking-[-0.01em]">Send tUSD across chains</h2>
        {address && balance !== undefined && <span className="text-[13px] text-ink-2">Balance {tusd(balance)}</span>}
      </div>

      <div className="relative mt-4 px-5">
        <ChainRow label="From" name={CHAIN_NAME[origin.chain.id]} top />
        <button type="button" onClick={() => setDir(dir === "base-uni" ? "uni-base" : "base-uni")} aria-label="Swap direction"
          className="absolute left-1/2 top-1/2 z-10 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-rule bg-surface text-ink-2 transition hover:rotate-180 hover:text-ink">
          <ArrowDownUp className="size-4" />
        </button>
        <ChainRow label="To" name={CHAIN_NAME[dest.chain.id]} />
      </div>

      <div className="mt-4 px-5">
        <label htmlFor="amount" className="text-[13px] text-ink-2">Amount</label>
        <div className="mt-1.5 flex items-baseline gap-2 border-b border-rule pb-2 focus-within:border-settled">
          <input id="amount" inputMode="decimal" autoComplete="off" value={input} onChange={(e) => setInput(e.target.value)}
            aria-invalid={amount === undefined && input !== ""}
            className="w-full bg-transparent text-[40px] font-light leading-none tracking-[-0.03em] tabular-nums outline-none" />
          <span className="text-[15px] text-ink-2">tUSD</span>
        </div>
        <div className="mt-2.5 flex gap-1.5">
          {PRESETS.map((p) => (
            <button key={p} type="button" onClick={() => setInput(p)}
              className={`h-7 rounded-md border px-2.5 text-[13px] transition-colors ${input === p ? "border-ink text-ink" : "border-rule text-ink-2 hover:text-ink"}`}>{p}</button>
          ))}
        </div>
      </div>

      <dl className="mx-5 mt-5 grid grid-cols-[1fr_auto] gap-y-1.5 border-t border-rule pt-4 text-[14px]">
        <dt className="text-ink-2">You receive</dt>
        <dd className="text-right font-medium">{amount ? `${tusd(quote(amount))} tUSD` : "–"}</dd>
        <dt className="text-ink-2">On</dt><dd className="text-right">{CHAIN_NAME[dest.chain.id]}</dd>
        <dt className="text-ink-2">Solver keeps</dt><dd className="text-right">0.1%</dd>
        <dt className="text-ink-2">If nobody fills it</dt><dd className="text-right">refunded after 1 hour</dd>
      </dl>

      <div className="p-5">
        {noGas ? (
          <a href={FAUCETS[origin.chain.id]} target="_blank" rel="noreferrer"
            className="flex h-12 w-full items-center justify-center gap-2 rounded-md border border-rule text-[15px] font-medium hover:border-ink-2">
            Get {CHAIN_NAME[origin.chain.id]} ETH for gas <ExternalLink className="size-4" />
          </a>
        ) : (
          <Button size="lg" className="w-full" onClick={action.run} disabled={!!action.disabled || !action.run} busy={tx.busy}>
            {tx.busy ? (tx.phase === "switching" ? "Switching chain…" : tx.phase === "wallet" ? "Confirm in your wallet…" : `${tx.label}…`) : action.label}
          </Button>
        )}
        <p className="mt-2.5 min-h-5 text-center text-[13px] text-ink-2">{action.disabled?.trim() || action.hint}</p>
      </div>
    </section>
  );
}

function ChainRow({ label, name, top }: { label: string; name: string; top?: boolean }) {
  return (
    <div className={`flex items-center justify-between border border-rule bg-paper/60 px-4 py-3 ${top ? "rounded-t-lg" : "-mt-px rounded-b-lg"}`}>
      <span className="text-[13px] text-ink-2">{label}</span>
      <span className="font-medium">{name}</span>
    </div>
  );
}
