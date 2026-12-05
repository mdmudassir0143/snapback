import type { Metadata, Viewport } from "next";
import { Instrument_Sans, JetBrains_Mono } from "next/font/google";
import { Providers } from "@/components/providers";
import "./globals.css";

// Instrument Sans: a sharp grotesk with a width axis; display sizes run slightly condensed.
const sans = Instrument_Sans({ subsets: ["latin"], variable: "--font-instrument", axes: ["wdth"], display: "swap" });
// Mono only for hashes, addresses and measured numbers.
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", weight: ["400", "500"], display: "swap" });

export const metadata: Metadata = {
  title: { default: "Snapback: cross-chain intents, settled in seconds", template: "%s · Snapback" },
  description:
    "The settlement oracle for the Open Intents Framework, run on Reactive Network. Solvers are repaid seconds after they fill instead of 16 minutes to 2 hours.",
};

export const viewport: Viewport = { themeColor: "#0a0c0f", colorScheme: "dark" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="min-h-dvh bg-paper text-ink">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-ink focus:px-3 focus:py-2 focus:text-paper">Skip to content</a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
