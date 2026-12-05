/** Snapback mark: value goes out along the line and snaps straight back. */
export function LogoMark({ className = "size-[22px]" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <path d="M3 8h13.5a4.5 4.5 0 0 1 0 9H8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M11 13.5 7.5 17l3.5 3.5" stroke="var(--settled)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2 text-[17px] font-semibold tracking-[-0.02em] [font-stretch:92%]">
      <LogoMark />
      Snapback
    </span>
  );
}
