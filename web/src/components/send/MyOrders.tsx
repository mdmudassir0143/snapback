"use client";
import type { Hex } from "viem";
import { useAccount } from "wagmi";
import { OrderList } from "@/components/activity/OrderList";
import { useSnapshot } from "@/hooks/useSnapshot";

/** The connected account's recent orders; picking one tracks it. */
export function MyOrders({ current, onPick }: { current?: Hex; onPick: (id: Hex | undefined) => void }) {
  const { address } = useAccount();
  const { snap } = useSnapshot();
  if (!address || !snap) return null;
  const mine = snap.orders.filter((o) => o.user.toLowerCase() === address.toLowerCase()).slice(0, 8);
  if (!mine.length) return null;
  return (
    <section aria-labelledby="mine-title">
      <h2 id="mine-title" className="mb-3 text-[15px] font-semibold">Your orders</h2>
      <OrderList orders={mine} onPick={onPick} current={current} />
    </section>
  );
}
