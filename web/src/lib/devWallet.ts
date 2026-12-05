import { createConnector } from "wagmi";
import { getAddress, numberToHex, type Address, type Chain, type EIP1193RequestFn } from "viem";
import { mnemonicToAccount } from "viem/accounts";

/** anvil's public development mnemonic. Its accounts are unlocked on the local devnet only. */
const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

/** Account 1 is the devnet "user"; account 2 is the solver bot, so the visitor can also play solver by hand. */
export const DEV_ACCOUNTS: readonly Address[] = [1, 2].map((i) => mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: i }).address);

/**
 * A wallet for the local devnet only. The devnet reuses the real testnet chain ids on localhost, which a browser
 * wallet would confuse with the real networks, so local mode signs nothing itself: anvil's accounts are unlocked and
 * transactions are forwarded to the chain's RPC as `eth_sendTransaction`.
 */
export function devWallet() {
  let chainId: number | undefined;
  let account: Address = DEV_ACCOUNTS[0];
  let connected = false;

  return createConnector<{ request: EIP1193RequestFn }>((config) => {
    const chainOf = (id: number): Chain => {
      const c = config.chains.find((x) => x.id === id);
      if (!c) throw new Error(`chain ${id} is not configured`);
      return c;
    };
    const rpc = async (method: string, params: unknown) => {
      const url = chainOf(chainId ?? config.chains[0].id).rpcUrls.default.http[0];
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params: params ?? [] }),
      });
      const json = await res.json();
      if (json.error) throw Object.assign(new Error(json.error.message), { code: json.error.code, data: json.error.data });
      return json.result;
    };
    const request = (async ({ method, params }: { method: string; params?: any }) => {
      switch (method) {
        case "eth_accounts":
        case "eth_requestAccounts":
          return [account];
        case "eth_chainId":
          return numberToHex(chainId ?? config.chains[0].id);
        case "wallet_switchEthereumChain": {
          chainId = Number(params[0].chainId);
          config.emitter.emit("change", { chainId });
          return null;
        }
        case "eth_sendTransaction":
          return rpc(method, [{ ...params[0], from: account }]);
        default:
          return rpc(method, params);
      }
    }) as EIP1193RequestFn;

    return {
      id: "dev-wallet",
      name: "Dev wallet",
      type: "devWallet",
      async connect(parameters) {
        chainId = parameters?.chainId ?? chainId ?? config.chains[0].id;
        connected = true;
        const accounts = (parameters?.withCapabilities ? [{ address: account, capabilities: {} }] : [account]) as any;
        return { accounts, chainId };
      },
      async disconnect() {
        connected = false;
      },
      async getAccounts() {
        return [account];
      },
      async getChainId() {
        return chainId ?? config.chains[0].id;
      },
      async getProvider() {
        return { request };
      },
      async isAuthorized() {
        return connected;
      },
      async switchChain({ chainId: id }) {
        chainId = id;
        config.emitter.emit("change", { chainId: id });
        return chainOf(id);
      },
      onAccountsChanged(accounts) {
        if (accounts[0]) {
          account = getAddress(accounts[0]);
          config.emitter.emit("change", { accounts: [account] });
        }
      },
      onChainChanged(id) {
        chainId = Number(id);
        config.emitter.emit("change", { chainId });
      },
      onDisconnect() {
        connected = false;
        config.emitter.emit("disconnect");
      },
      /** Switch between the devnet user and solver accounts. */
      setAccount(a: Address) {
        account = a;
        config.emitter.emit("change", { accounts: [a] });
      },
    };
  });
}
