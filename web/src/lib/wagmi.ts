import { createConfig, createStorage, http, type Config, type CreateConnectorFn } from "wagmi";
import { baseAccount, injected, safe, walletConnect } from "wagmi/connectors";
import { devWallet } from "./devWallet";
import type { Network, NetworkName } from "./networks";

export type ConnectorId = "dev-wallet" | "injected" | "baseAccount" | "safe" | "walletConnect";

/**
 * Which wallets a network offers. The local devnet reuses real chain ids on localhost, so only the dev wallet is safe
 * there; the dev wallet never appears on testnet. WalletConnect needs a project id (NEXT_PUBLIC_WC_PROJECT_ID).
 */
export function connectorPlan(name: NetworkName, wcProjectId?: string): ConnectorId[] {
  if (name === "local") return ["dev-wallet"];
  const ids: ConnectorId[] = ["injected", "baseAccount", "safe"];
  if (wcProjectId) ids.push("walletConnect");
  return ids;
}

function create(id: ConnectorId, wcProjectId?: string): CreateConnectorFn {
  switch (id) {
    case "dev-wallet":
      return devWallet();
    case "injected":
      return injected({ shimDisconnect: true });
    case "baseAccount":
      return baseAccount({ appName: "Snapback" });
    case "safe":
      return safe({ allowedDomains: [/app\.safe\.global$/], shimDisconnect: true });
    case "walletConnect":
      return walletConnect({ projectId: wcProjectId!, showQrModal: true, metadata: {
        name: "Snapback", description: "Solvers repaid in seconds", url: typeof location === "undefined" ? "https://snapback.local" : location.origin, icons: [],
      } });
  }
}

/** wagmi config for a network: its two origin/destination chains, read through the network's RPCs. */
export function makeConfig(net: Network): Config {
  const wcProjectId = process.env.NEXT_PUBLIC_WC_PROJECT_ID || undefined;
  const [a, b] = net.sides.map((s) => s.chain);
  return createConfig({
    chains: [a, b],
    connectors: connectorPlan(net.name, wcProjectId).map((id) => create(id, wcProjectId)),
    transports: { [a.id]: http(a.rpcUrls.default.http[0]), [b.id]: http(b.rpcUrls.default.http[0]) },
    ssr: false,
    multiInjectedProviderDiscovery: net.name !== "local",
    // Remembers the last wallet per network so a reload reconnects (browser only; the app is client-rendered).
    storage: typeof window === "undefined" ? null : createStorage({ storage: window.localStorage, key: `snapback.${net.name}` }),
  });
}
