"use client";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { HeroGround } from "@/components/landing/HeroGround";
import { ProductFrame } from "@/components/landing/ProductFrame";
import { useNetwork } from "@/hooks/useNetwork";
import { useSnapshot } from "@/hooks/useSnapshot";
import { secs } from "@/lib/format";
import { fullLoops, median } from "@/lib/scanner";

export function Hero() {
  const { net } = useNetwork();
  const { snap } = useSnapshot();
  const samples = snap ? fullLoops(snap.orders, 1) : [];
  const fast = median(samples);
  const where = net?.name === "local" ? "on the local devnet (emulated Reactive)" : "on Base Sepolia, Unichain Sepolia and Reactive Lasna";

  return (
    <section className="relative isolate -mt-14 flex min-h-[100svh] items-center overflow-hidden pt-14">
      <HeroGround />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-b from-transparent to-paper" />
      <div className="relative mx-auto grid w-full max-w-[1240px] items-center gap-14 px-5 py-20 md:px-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,500px)] lg:gap-14">
        <div>
          <h1 className="enter text-[44px] font-[560] leading-[0.98] tracking-[-0.035em] [font-stretch:88%] sm:text-[58px] lg:text-[62px] xl:text-[72px]" style={{ animationDelay: "60ms" }}>
            Cross-chain intents, settled in seconds.
          </h1>
          <p className="enter mt-6 max-w-[46ch] text-[17px] leading-relaxed text-ink-2" style={{ animationDelay: "140ms" }}>
            Snapback is the settlement oracle for the Open Intents Framework, run on Reactive Network. A solver who fills
            your order is repaid moments later, not after 16 minutes to 2 hours, so the same capital fills again.
          </p>
          <div className="enter mt-9 flex flex-wrap gap-3" style={{ animationDelay: "220ms" }}>
            <Link href="/app/" className="group inline-flex h-12 items-center gap-2 rounded-[7px] bg-ink px-5 text-[15px] font-medium text-paper shadow-[0_8px_24px_-12px_rgb(255_255_255/0.4)] transition-[transform,background-color] duration-150 ease-[var(--ease-out)] hover:bg-white active:scale-[0.97]">
              Open the app <ArrowRight className="size-4 transition-transform duration-200 ease-[var(--ease-out)] group-hover:translate-x-0.5" />
            </Link>
            <Link href="#how" className="inline-flex h-12 items-center rounded-[7px] px-5 text-[15px] font-medium text-ink ring-1 ring-inset ring-rule-2 transition-[transform,background-color] duration-150 hover:bg-surface active:scale-[0.97]">
              See how it works
            </Link>
          </div>
          <p className="enter mt-10 flex items-center gap-2.5 text-[14px] text-ink-2" style={{ animationDelay: "300ms" }} aria-live="polite">
            <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-settled/50" /><span className="relative size-2 rounded-full bg-settled" /></span>
            {fast !== undefined
              ? <span><span className="font-mono text-ink">{secs(fast)}</span> median from fill to attestation over {samples.length} settlements, {where}.</span>
              : <span>{!net ? "Not deployed yet." : !snap ? "Reading the chains…" : `Waiting for the first settlement ${where}.`}</span>}
          </p>
        </div>
        <div className="enter" style={{ animationDelay: "380ms", animationDuration: "900ms" }}>
          <ProductFrame />
        </div>
      </div>
    </section>
  );
}
