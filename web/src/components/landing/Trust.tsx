const TRUSTED = [
  ["Reactive Network reports honestly", "Its validators and callback proxies deliver each fill as it happened. The oracle accepts a callback only from the chain's Reactive proxy, sent by our contract. This is the same kind of trust as other oracle networks, not a light-client proof."],
  ["Fast fills aren't reorged away", "Reactive acts before the destination is final. Fast attestations are capped by the solver's bond, which stays locked for the safety window."],
  ["The guardian slashes honestly", "If a bonded fill disappears, a guardian key slashes the bond to make the user whole. Proof-based disputes are on the roadmap."],
  ["The owner configures honestly", "The reactive contract's owner registers routes and settlers. On the testnets this is one key; production would freeze it or put it behind a timelock."],
] as const;

const UNTRUSTED = [
  ["Solvers", "Paid only against a fill that matches the order exactly, and Fast only up to their own bond. A cheap bogus fill can't block the real one."],
  ["This website and the bot", "They read chains and send ordinary transactions. Neither holds funds or can attest."],
  ["Us", "No Snapback contract can move escrowed funds. The OIF escrow pays the solver on a valid proof or refunds the user after expiry."],
] as const;

export function Trust() {
  return (
    <section id="trust" className="scroll-mt-20 border-t border-rule">
      <div className="mx-auto max-w-[1240px] px-5 py-24 md:px-8 md:py-32">
        <h2 className="max-w-[18ch] text-[34px] font-[560] leading-[1.04] tracking-[-0.03em] md:text-[48px]">Fast because it trusts something. Here is what.</h2>
        <div className="mt-12 grid gap-12 md:grid-cols-2 md:gap-16">
          <div>
            <h3 className="text-[15px] font-semibold">You trust</h3>
            <dl className="mt-4 divide-y divide-rule border-y border-rule">
              {TRUSTED.map(([t, d]) => (
                <div key={t} className="py-4"><dt className="font-medium">{t}</dt><dd className="mt-1 text-[14.5px] leading-relaxed text-ink-2">{d}</dd></div>
              ))}
            </dl>
          </div>
          <div>
            <h3 className="text-[15px] font-semibold">You don&apos;t trust</h3>
            <dl className="mt-4 divide-y divide-rule border-y border-rule">
              {UNTRUSTED.map(([t, d]) => (
                <div key={t} className="py-4"><dt className="font-medium">{t}</dt><dd className="mt-1 text-[14.5px] leading-relaxed text-ink-2">{d}</dd></div>
              ))}
            </dl>
            <p className="mt-6 text-[14.5px] leading-relaxed text-ink-2">
              <span className="font-medium text-ink">If Reactive stops,</span> users lose nothing: the escrow&apos;s refund works after
              expiry, and Snapback refunds unfilled orders automatically while it runs. A solver who already filled waits until
              attestations resume.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
