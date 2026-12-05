"use client";
import * as Dialog from "@radix-ui/react-dialog";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Copy, LogOut, Users, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useAccount, useConnect, useConnectors, useDisconnect, type Connector } from "wagmi";
import { Button } from "@/components/ui/Button";
import { useNetwork } from "@/hooks/useNetwork";
import { DEV_ACCOUNTS } from "@/lib/devWallet";

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const inSafe = () => typeof window !== "undefined" && window.self !== window.top;

type Option = { connector: Connector; title: string; note: string; disabledReason?: string; href?: string };

function options(connectors: readonly Connector[]): Option[] {
  const discovered = connectors.filter((c) => c.type === "injected" && c.id !== "injected");
  const out: Option[] = [];
  for (const c of connectors) {
    if (c.id === "injected" && discovered.length) continue; // specific wallets were announced; skip the generic entry
    if (c.type === "injected") {
      out.push({ connector: c, title: c.id === "injected" ? "Browser wallet" : c.name, note: "MetaMask, Rabby and other browser extensions" });
    } else if (c.id === "baseAccount") {
      out.push({ connector: c, title: "Base Account", note: "Smart wallet with a passkey. Approve and open in one confirmation." });
    } else if (c.id === "safe") {
      out.push({
        connector: c, title: "Safe", note: "Use a Safe multisig as the order owner.",
        disabledReason: inSafe() ? undefined : "Open Snapback from Safe{Wallet} to connect a Safe.",
        href: inSafe() ? undefined : `https://app.safe.global/share/safe-app?appUrl=${encodeURIComponent(location.origin + location.pathname)}`,
      });
    } else if (c.id === "walletConnect") {
      out.push({ connector: c, title: "WalletConnect", note: "Mobile wallets by QR code" });
    } else if (c.id === "dev-wallet") {
      out.push({ connector: c, title: "Dev wallet", note: "Local devnet only: an unlocked test account, no extension needed." });
    }
  }
  return out;
}

/** Wallet entry point: a chooser when disconnected, an account menu when connected. */
export function ConnectMenu() {
  const { net } = useNetwork();
  return net ? <ConnectMenuInner /> : <span className="inline-block h-8 w-[118px] rounded-md border border-rule" aria-hidden />;
}

function ConnectMenuInner() {
  const { net } = useNetwork();
  const { address, connector, isConnected } = useAccount();
  const connectors = useConnectors();
  const { connectAsync, isPending, variables } = useConnect();
  const { disconnect } = useDisconnect();
  const [open, setOpen] = useState(false);
  if (!net) return null;

  if (isConnected && address) {
    const dev = connector?.id === "dev-wallet";
    return (
      <Menu.Root>
        <Menu.Trigger asChild>
          <Button variant="secondary" size="sm" className="font-mono text-[12.5px]">
            <span className="size-1.5 rounded-full bg-settled" aria-hidden />
            {short(address)}
            <ChevronDown className="size-3.5 text-ink-2" />
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content align="end" sideOffset={6} className="z-50 min-w-60 rounded-lg border border-rule bg-surface p-1.5 text-sm shadow-[0_8px_30px_-12px_rgb(0_0_0/0.25)]">
            <div className="px-2.5 pb-2 pt-1.5">
              <div className="text-[12px] text-ink-2">Connected with {connector?.name}</div>
              <div className="mt-0.5 break-all font-mono text-[12px]">{address}</div>
            </div>
            <Menu.Separator className="my-1 h-px bg-rule" />
            <Menu.Item onSelect={() => { navigator.clipboard.writeText(address); toast("Address copied"); }}
              className="flex cursor-default items-center gap-2 rounded-md px-2.5 py-2 outline-none data-[highlighted]:bg-paper">
              <Copy className="size-4 text-ink-2" /> Copy address
            </Menu.Item>
            {dev && DEV_ACCOUNTS.map((a, i) => (
              <Menu.Item key={a} onSelect={() => (connector as any).setAccount?.(a)}
                className="flex cursor-default items-center gap-2 rounded-md px-2.5 py-2 outline-none data-[highlighted]:bg-paper">
                {a === address ? <Check className="size-4 text-settled" /> : <Users className="size-4 text-ink-2" />}
                Use the {i === 0 ? "user" : "solver"} account
              </Menu.Item>
            ))}
            <Menu.Item onSelect={() => disconnect()}
              className="flex cursor-default items-center gap-2 rounded-md px-2.5 py-2 text-error outline-none data-[highlighted]:bg-paper">
              <LogOut className="size-4" /> Disconnect
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    );
  }

  const list = options(connectors);
  const connect = async (o: Option) => {
    try {
      await connectAsync({ connector: o.connector });
      setOpen(false);
    } catch (e) {
      const msg = (e as Error).message ?? "";
      toast.error(/reject|denied|cancel/i.test(msg) ? "Cancelled in wallet" : `Could not connect: ${msg.split("\n")[0]}`);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button size="sm">Connect wallet</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[3px] data-[state=open]:animate-[fade_150ms_ease-out]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-rule bg-surface p-5 shadow-[0_24px_60px_-20px_rgb(0_0_0/0.35)] data-[state=open]:animate-[rise_180ms_cubic-bezier(.2,.8,.2,1)]">
          <div className="flex items-start justify-between">
            <div>
              <Dialog.Title className="text-[17px] font-semibold tracking-[-0.01em]">Connect a wallet</Dialog.Title>
              <Dialog.Description className="mt-1 text-[13px] text-ink-2">
                {net.name === "local" ? "The local devnet uses a built-in test account." : "Base Sepolia and Unichain Sepolia. Test tokens only."}
              </Dialog.Description>
            </div>
            <Dialog.Close aria-label="Close" className="grid size-8 place-items-center rounded-md text-ink-2 hover:text-ink"><X className="size-4" /></Dialog.Close>
          </div>
          <ul className="mt-4 grid gap-2">
            {list.map((o) => {
              const pending = isPending && variables?.connector === o.connector;
              return (
                <li key={o.connector.uid}>
                  {o.disabledReason ? (
                    <div className="rounded-lg border border-rule px-3.5 py-3">
                      <div className="flex items-center justify-between"><span className="font-medium">{o.title}</span></div>
                      <p className="mt-0.5 text-[13px] text-ink-2">{o.note}</p>
                      <p className="mt-1.5 text-[13px]">{o.disabledReason}{" "}
                        {o.href && <a href={o.href} target="_blank" rel="noreferrer" className="text-settled underline underline-offset-2">Open in Safe{"{"}Wallet{"}"}</a>}</p>
                    </div>
                  ) : (
                    <button onClick={() => connect(o)} disabled={isPending}
                      className="group flex w-full items-center gap-3 rounded-lg border border-rule px-3.5 py-3 text-left transition-colors hover:border-ink-2 disabled:opacity-60">
                      {o.connector.icon ? <img src={o.connector.icon} alt="" className="size-7 rounded-md" /> : <span className="grid size-7 place-items-center rounded-md bg-paper text-[12px] font-semibold text-ink-2">{o.title[0]}</span>}
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{o.title}</span>
                        <span className="block text-[13px] text-ink-2">{o.note}</span>
                      </span>
                      <span className="text-[13px] text-ink-2">{pending ? "Check wallet…" : ""}</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
