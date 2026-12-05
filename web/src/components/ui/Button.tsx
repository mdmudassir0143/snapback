import { forwardRef, type ButtonHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "quiet" | "danger";
const styles: Record<Variant, string> = {
  primary: "bg-ink text-paper hover:bg-white shadow-[0_1px_0_rgb(255_255_255/0.4)_inset,0_8px_24px_-12px_rgb(255_255_255/0.35)]",
  secondary: "bg-surface text-ink ring-1 ring-inset ring-rule-2 hover:bg-surface-2",
  quiet: "text-ink-2 hover:text-ink",
  danger: "text-error ring-1 ring-inset ring-error/40 hover:bg-error/10",
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" | "lg"; busy?: boolean };

/** One button for the whole site: presses at 0.97 (feedback), keeps its width while busy with a quiet progress line. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "md", busy, className = "", children, disabled, ...rest }, ref,
) {
  const sz = size === "sm" ? "h-8 px-3 text-[13px]" : size === "lg" ? "h-12 px-5 text-[15px]" : "h-10 px-4 text-[14px]";
  return (
    <button
      ref={ref}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`relative inline-flex select-none items-center justify-center gap-2 overflow-hidden rounded-[7px] font-medium tracking-[-0.005em] transition-[transform,background-color,color,box-shadow] duration-150 ease-[var(--ease-out)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100 ${sz} ${styles[variant]} ${className}`}
      {...rest}
    >
      {children}
      {busy && <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 animate-[busy_1.1s_ease-in-out_infinite] bg-current opacity-50" />}
    </button>
  );
});
