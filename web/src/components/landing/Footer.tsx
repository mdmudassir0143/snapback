"use client";
import { Wordmark } from "@/components/ui/Logo";
import { useNetwork } from "@/hooks/useNetwork";
import { CHAIN_NAME, LASNA_ID } from "@/lib/networks";

export function Footer() {
  const { net } = useNetwork();
  const rows = net ? [
    { chain: LASNA_ID, items: [["SnapbackReactive", net.reactive]] },
    ...net.sides.map((s) => ({ chain: s.chain.id, items: [["SnapbackOracle", s.oracle], ["SolverBondVault", s.vault], ["OIF escrow", s.escrow], ["OIF output settler", s.outputSettler], ["tUSD", s.token]] })),
  ] : [];
  return (
    <footer className="border-t border-rule">
      <div className="mx-auto grid max-w-[1240px] gap-10 px-5 py-14 md:grid-cols-[240px_1fr] md:px-8">
        <div className="text-[14px] text-ink-2">
          <Wordmark />
          <p className="mt-3 max-w-[30ch]">A Reactive Network settlement oracle for the Open Intents Framework. Built for the Reactive Omni Buildathon.</p>
        </div>
        {net && (
          <div className="grid gap-8 sm:grid-cols-3">
            {rows.map((r) => (
              <div key={r.chain}>
                <h3 className="text-[13px] font-semibold">{CHAIN_NAME[r.chain]}</h3>
                <dl className="mt-2 grid gap-1.5 text-[12.5px]">
                  {r.items.map(([k, a]) => {
                    const url = net.addressUrl(r.chain, a);
                    return (
                      <div key={k}>
                        <dt className="text-ink-2">{k}</dt>
                        <dd className="font-mono">{url ? <a href={url} target="_blank" rel="noreferrer" className="hover:text-settled">{a.slice(0, 10)}…{a.slice(-6)}</a> : `${a.slice(0, 10)}…${a.slice(-6)}`}</dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            ))}
          </div>
        )}
      </div>
    </footer>
  );
}
