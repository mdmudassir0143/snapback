import type { Metadata } from "next";
import { AppShell } from "@/components/app/AppShell";
import { Header } from "@/components/Header";

export const metadata: Metadata = {
  title: "App",
  description: "Open a cross-chain order, watch a solver fill it, and see it repaid in seconds through Reactive Network.",
};

export default function AppPage() {
  return (
    <>
      <Header />
      <main id="main" className="mx-auto max-w-[1240px] px-5 pb-24 pt-10 md:px-8">
        <AppShell />
      </main>
    </>
  );
}
