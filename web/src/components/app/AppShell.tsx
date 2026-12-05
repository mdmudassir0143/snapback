"use client";
import * as Tabs from "@radix-ui/react-tabs";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Hex } from "viem";
import { useAccount } from "wagmi";
import { Balances } from "@/components/app/Balances";
import { Activity } from "@/components/activity/Activity";
import { OrderTracker } from "@/components/send/OrderTracker";
import { SendPanel } from "@/components/send/SendPanel";
import { MyOrders } from "@/components/send/MyOrders";
import { Solve } from "@/components/solve/Solve";
import { useNetwork } from "@/hooks/useNetwork";

type Tab = "send" | "solve" | "activity";

function readUrl(): { tab: Tab; order?: Hex; fill?: Hex } {
  const q = new URLSearchParams(window.location.search);
  const tab = (["send", "solve", "activity"].includes(q.get("tab") ?? "") ? q.get("tab") : "send") as Tab;
  return { tab, order: (q.get("order") as Hex) || undefined, fill: (q.get("fill") as Hex) || undefined };
}

function writeUrl(p: Record<string, string | undefined>) {
  const u = new URL(window.location.href);
  for (const [k, v] of Object.entries(p)) v ? u.searchParams.set(k, v) : u.searchParams.delete(k);
  window.history.replaceState(null, "", u);
}

/** The wallet app: Send, Solve, Activity. Tab, tracked order and order-to-fill live in the URL, so reloads resume. */
export function AppShell() {
  const { net, name } = useNetwork();
  const [tab, setTab] = useState<Tab>("send");
  const [order, setOrder] = useState<Hex>();
  const [fill, setFill] = useState<Hex>();
  useEffect(() => { const u = readUrl(); setTab(u.tab); setOrder(u.order); setFill(u.fill); }, []);

  const go = useCallback((t: Tab, extra: Record<string, string | undefined> = {}) => {
    setTab(t);
    writeUrl({ tab: t === "send" ? undefined : t, ...extra });
  }, []);
  const track = useCallback((id: Hex | undefined) => { setOrder(id); writeUrl({ order: id }); }, []);
  const fillYourself = useCallback((id: Hex) => { setFill(id); go("solve", { fill: id }); }, [go]);

  if (!name) return <AppSkeleton />;
  if (!net) {
    return (
      <Empty title="Nothing is deployed yet">
        Run <code className="font-mono text-[13px]">./scripts/local-devnet.sh</code> for a local network, or{" "}
        <code className="font-mono text-[13px]">./scripts/deploy-testnet.sh</code> for the testnets, then reload.
      </Empty>
    );
  }

  return (
    <Tabs.Root value={tab} onValueChange={(v) => go(v as Tab)}>
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-rule">
        <Tabs.List aria-label="App sections" className="-mb-px flex gap-6">
          {(["send", "solve", "activity"] as const).map((t) => (
            <Tabs.Trigger key={t} value={t}
              className="border-b-2 border-transparent pb-3 text-[15px] text-ink-2 transition-colors hover:text-ink data-[state=active]:border-ink data-[state=active]:text-ink">
              {t === "send" ? "Send" : t === "solve" ? "Solve" : "Activity"}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="pb-3"><Balances /></div>
      </div>

      <Tabs.Content value="send" className="pt-8 outline-none">
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)] lg:gap-10">
          <SendPanel onOpened={track} />
          <div className="grid gap-6">
            {order ? <OrderTracker orderId={order} onFillYourself={fillYourself} /> : <NextSteps />}
            <MyOrders current={order} onPick={track} />
          </div>
        </div>
      </Tabs.Content>
      <Tabs.Content value="solve" className="pt-8 outline-none">
        <Solve focus={fill} onFocusDone={() => { setFill(undefined); writeUrl({ fill: undefined }); }} />
      </Tabs.Content>
      <Tabs.Content value="activity" className="pt-8 outline-none">
        <Activity onPick={(id) => { track(id); go("send", { order: id }); }} />
      </Tabs.Content>
    </Tabs.Root>
  );
}

function NextSteps() {
  const { isConnected } = useAccount();
  return (
    <div className="rounded-xl border border-dashed border-rule px-6 py-8">
      <h2 className="text-[17px] font-semibold tracking-[-0.01em]">What happens when you send</h2>
      <ol className="mt-4 grid gap-3 text-[14.5px] text-ink-2">
        <li><span className="text-ink">Your tUSD goes into the OIF escrow</span> on the chain you send from.</li>
        <li><span className="text-ink">A solver pays you out</span> on the other chain, usually within seconds.</li>
        <li><span className="text-ink">Reactive Network sees that payment</span> and tells the escrow, which repays the solver.</li>
      </ol>
      <p className="mt-5 text-[14px] text-ink-2">{isConnected ? "Pick an amount and open an order: this panel then follows it live." : "Connect a wallet to try it."}</p>
    </div>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-rule px-6 py-10">
      <h2 className="text-[17px] font-semibold">{title}</h2>
      <p className="mt-2 max-w-prose text-[14.5px] text-ink-2">{children}</p>
    </div>
  );
}

function AppSkeleton() {
  return <div aria-busy className="h-[520px] animate-pulse rounded-xl border border-rule bg-surface/60" />;
}
