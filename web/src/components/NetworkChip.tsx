"use client";
import { useNetwork } from "@/hooks/useNetwork";

const LABEL = { local: "Local devnet", testnet: "Testnet" } as const;

/** Which deployment the page reads. A switch when both exist, a quiet label otherwise. */
export function NetworkChip() {
  const { name, available, setNetwork } = useNetwork();
  if (!name) return null;
  if (available.length < 2) {
    return (
      <span className="inline-flex h-8 items-center gap-2 rounded-md border border-rule px-2.5 text-[13px] text-ink-2">
        <span className={`size-1.5 rounded-full ${name === "local" ? "bg-waiting" : "bg-settled"}`} />
        {LABEL[name]}
      </span>
    );
  }
  return (
    <div role="radiogroup" aria-label="Network" className="inline-flex h-8 rounded-md border border-rule p-0.5 text-[13px]">
      {available.map((n) => (
        <button key={n} role="radio" aria-checked={n === name} onClick={() => setNetwork(n)}
          className={`rounded-[5px] px-2.5 transition-colors ${n === name ? "bg-ink text-paper" : "text-ink-2 hover:text-ink"}`}>
          {LABEL[n]}
        </button>
      ))}
    </div>
  );
}
