"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Toaster } from "sonner";
import { WagmiProvider } from "wagmi";
import { NetworkProvider, useNetwork } from "@/hooks/useNetwork";
import { SnapshotProvider } from "@/hooks/useSnapshot";
import { makeConfig } from "@/lib/wagmi";

function Inner({ children }: { children: ReactNode }) {
  const { net } = useNetwork();
  const config = useMemo(() => (net ? makeConfig(net) : undefined), [net]);
  const body = <SnapshotProvider net={net}>{children}</SnapshotProvider>;
  // A fresh wagmi config per network: chains and RPCs differ, and wallets must not carry state across.
  return config ? <WagmiProvider key={net!.name} config={config} reconnectOnMount>{body}</WagmiProvider> : body;
}

/**
 * Network, wallet and live-data context. Static content prerenders normally; wallet hooks only run under
 * `<WalletGate>` (wagmi exists once a network is chosen in the browser) and live views show loading until the first
 * snapshot arrives.
 */
export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { refetchInterval: 4_000 } } }));
  return (
    <QueryClientProvider client={queryClient}>
      <NetworkProvider>
        <Inner>{children}</Inner>
      </NetworkProvider>
      <Toaster position="bottom-right" toastOptions={{ className: "!bg-surface !text-ink !border-rule !font-sans" }} />
    </QueryClientProvider>
  );
}

/** Renders `children` only where wagmi hooks are usable (a network is chosen and the wallet config exists). */
export function WalletGate({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const { net } = useNetwork();
  return net ? <>{children}</> : <>{fallback}</>;
}
