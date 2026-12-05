import { Header } from "@/components/Header";
import { Compare } from "@/components/landing/Compare";
import { FastOrSafe } from "@/components/landing/FastOrSafe";
import { Footer } from "@/components/landing/Footer";
import { Hero } from "@/components/landing/Hero";
import { LiveFeed } from "@/components/landing/LiveFeed";
import { PathFigure } from "@/components/landing/PathFigure";
import { Trust } from "@/components/landing/Trust";

export default function Home() {
  return (
    <>
      <Header />
      <main id="main">
        <Hero />
        <Compare />
        <PathFigure />
        <FastOrSafe />
        <Trust />
        <LiveFeed />
      </main>
      <Footer />
    </>
  );
}
