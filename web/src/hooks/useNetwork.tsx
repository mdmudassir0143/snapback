"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { availableNetworks, network, type Network, type NetworkName } from "@/lib/networks";

type Ctx = { net: Network | undefined; name: NetworkName | undefined; available: NetworkName[]; setNetwork: (n: NetworkName) => void };
const NetworkContext = createContext<Ctx | null>(null);

function initial(available: NetworkName[]): NetworkName | undefined {
  const q = new URLSearchParams(window.location.search).get("net") as NetworkName | null;
  if (q && available.includes(q)) return q;
  const saved = window.localStorage.getItem("snapback.net") as NetworkName | null;
  if (saved && available.includes(saved)) return saved;
  return available[0]; // testnet first when deployed
}

/**
 * Which deployment the page talks to. Persisted in `?net=` (shareable) and localStorage. Chosen after mount, so the
 * prerendered HTML is the same for everyone and live parts show their loading state until then.
 */
export function NetworkProvider({ children }: { children: ReactNode }) {
  const available = availableNetworks();
  const [name, setName] = useState<NetworkName | undefined>(undefined);
  useEffect(() => setName(initial(available)), []); // eslint-disable-line react-hooks/exhaustive-deps
  const setNetwork = useCallback((n: NetworkName) => {
    setName(n);
    window.localStorage.setItem("snapback.net", n);
    const u = new URL(window.location.href);
    u.searchParams.set("net", n);
    window.history.replaceState(null, "", u);
  }, []);
  return (
    <NetworkContext.Provider value={{ net: name ? network(name) : undefined, name, available, setNetwork }}>
      {children}
    </NetworkContext.Provider>
  );
}

export function useNetwork(): Ctx {
  const c = useContext(NetworkContext);
  if (!c) throw new Error("useNetwork outside NetworkProvider");
  return c;
}
