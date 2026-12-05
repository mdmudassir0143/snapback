"use client";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Menu as MenuIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { NetworkChip } from "@/components/NetworkChip";
import { Wordmark } from "@/components/ui/Logo";
import { ConnectMenu } from "@/components/wallet/ConnectMenu";

const NAV = [
  { href: "/#how", label: "How it works" },
  { href: "/#trust", label: "Trust" },
  { href: "/app/", label: "App" },
];

export function Header() {
  const path = usePathname();
  return (
    <header className="sticky top-0 z-40 border-b border-rule bg-paper/70 backdrop-blur-xl backdrop-saturate-150">
      <div className="mx-auto flex h-14 max-w-[1240px] items-center gap-6 px-5 md:px-8">
        <Link href="/" aria-label="Snapback home" className="shrink-0"><Wordmark /></Link>
        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV.map((n) => {
            const active = n.href === "/app/" ? path.startsWith("/app") : false;
            return (
              <Link key={n.href} href={n.href}
                className={`rounded-md px-3 py-1.5 text-[14px] transition-colors duration-150 ${active ? "text-ink" : "text-ink-2 hover:text-ink"}`}>
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <span className="hidden sm:inline-flex"><NetworkChip /></span>
          <ConnectMenu />
          <Menu.Root>
            <Menu.Trigger aria-label="Open menu" className="grid size-9 place-items-center rounded-md text-ink-2 hover:text-ink md:hidden">
              <MenuIcon className="size-[18px]" />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content align="end" sideOffset={8} className="z-50 w-56 rounded-lg border border-rule bg-surface p-1.5 shadow-[0_8px_30px_-12px_rgb(0_0_0/0.25)]">
                {NAV.map((n) => (
                  <Menu.Item key={n.href} asChild>
                    <Link href={n.href} className="block rounded-md px-3 py-2.5 text-[15px] outline-none data-[highlighted]:bg-paper">{n.label}</Link>
                  </Menu.Item>
                ))}
                <div className="px-3 pb-1.5 pt-2.5 sm:hidden"><NetworkChip /></div>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </div>
      </div>
    </header>
  );
}
