"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Scanner, type Snapshot } from "@/lib/scanner";
import type { Network } from "@/lib/networks";

type Ctx = { snap: Snapshot | undefined; refresh: () => void };
const SnapshotContext = createContext<Ctx>({ snap: undefined, refresh: () => {} });

/** One chain reader per network, polled on the network's cadence, shared by every live view on the page. */
export function SnapshotProvider({ net, children }: { net: Network | undefined; children: ReactNode }) {
  const [snap, setSnap] = useState<Snapshot>();
  const kick = useRef<() => void>(() => {});
  useEffect(() => {
    setSnap(undefined);
    if (!net) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    const scanner = new Scanner(net);
    const loop = async () => {
      if (running) return;
      running = true;
      clearTimeout(timer);
      try {
        const s = await scanner.tick();
        if (!stop) setSnap(s);
      } catch (e) {
        if (!stop) setSnap((p) => ({ ...(p ?? { orders: [], solvers: [], withdrawals: [], chains: [], reactive: undefined }), updatedAt: Date.now(), error: String((e as Error).message ?? e) }));
      }
      running = false;
      if (!stop) timer = setTimeout(loop, net.pollMs);
    };
    kick.current = () => void loop();
    loop();
    return () => { stop = true; clearTimeout(timer); };
  }, [net]);
  return <SnapshotContext.Provider value={{ snap, refresh: () => kick.current() }}>{children}</SnapshotContext.Provider>;
}

export const useSnapshot = () => useContext(SnapshotContext);
