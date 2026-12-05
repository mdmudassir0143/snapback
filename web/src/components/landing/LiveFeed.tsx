"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { OrderList } from "@/components/activity/OrderList";
import { useNetwork } from "@/hooks/useNetwork";
import { useSnapshot } from "@/hooks/useSnapshot";

export function LiveFeed() {
  const { net } = useNetwork();
  const { snap } = useSnapshot();
  const router = useRouter();
  return (
    <section className="border-t border-rule">
      <div className="mx-auto max-w-[1240px] px-5 py-24 md:px-8 md:py-32">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-[34px] font-[560] leading-[1.04] tracking-[-0.03em] md:text-[48px]">Happening now</h2>
          <Link href="/app/?tab=activity" className="text-[14.5px] text-settled hover:underline">All activity</Link>
        </div>
        <div className="mt-8">
          {!net ? <p className="text-[14.5px] text-ink-2">Nothing deployed yet.</p>
            : !snap ? <p className="text-[14.5px] text-ink-2">Reading Base Sepolia, Unichain Sepolia and Reactive Lasna…</p>
            : <OrderList orders={snap.orders.slice(0, 6)} onPick={(id) => router.push(`/app/?order=${id}`)} empty="No orders yet. Send the first one from the app." />}
        </div>
      </div>
    </section>
  );
}
