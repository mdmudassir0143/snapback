"use client";
import { useState } from "react";
import { toast } from "sonner";
import { useAccount, useSwitchChain } from "wagmi";
import { useNetwork } from "./useNetwork";
import { useSnapshot } from "./useSnapshot";

export type TxPhase = "idle" | "switching" | "wallet" | "pending";

/** Short, human reason for a failed wallet action. */
export function explain(e: unknown): string {
  const err = e as { shortMessage?: string; message?: string; details?: string };
  const msg = err?.shortMessage || err?.message || String(e);
  if (/user (rejected|denied)|rejected the request|denied transaction|cancel/i.test(msg)) return "Cancelled in wallet";
  if (/insufficient funds/i.test(msg)) return "Not enough ETH for gas on this chain";
  return msg.split("\n")[0].slice(0, 160);
}

/**
 * Runs one wallet action on `chainId`: switches chain first if needed, shows "check your wallet", then a pending toast
 * with the explorer link, then refreshes the chain snapshot. Returns the action's result, or undefined if it failed.
 */
export function useTx() {
  const { net } = useNetwork();
  const { chainId: current } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { refresh } = useSnapshot();
  const [phase, setPhase] = useState<TxPhase>("idle");
  const [label, setLabel] = useState<string>();

  /** `labels.pending` shows while it runs ("Opening order"), `labels.done` when it lands ("Order opened"). */
  async function run<T>(labels: { pending: string; done: string }, chainId: number, send: () => Promise<{ hash?: `0x${string}`; wait: () => Promise<T> }>): Promise<T | undefined> {
    const what = labels.pending;
    setLabel(what);
    try {
      if (current !== chainId) {
        setPhase("switching");
        await switchChainAsync({ chainId });
      }
      setPhase("wallet");
      const { hash, wait } = await send();
      setPhase("pending");
      const url = hash ? net?.txUrl(chainId, hash) : undefined;
      const id = toast.loading(what, { description: url ? <a href={url} target="_blank" rel="noreferrer" className="underline">View transaction</a> : "Waiting for the chain" });
      try {
        const out = await wait();
        toast.success(labels.done, { id, description: undefined });
        refresh();
        return out;
      } catch (e) {
        toast.error(explain(e), { id, description: undefined });
        return undefined;
      }
    } catch (e) {
      toast.error(explain(e));
      return undefined;
    } finally {
      setPhase("idle");
      setLabel(undefined);
    }
  }

  return { run, phase, label, busy: phase !== "idle" };
}
