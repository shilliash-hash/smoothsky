import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

type FidsVariant = "classic" | "board";

/**
 * Split-flap readout. `classic` keeps the original instrument tile (landing page, home base);
 * `board` is the high-contrast Solari face used on the flight board. `flip` plays a one-off
 * CSS flip on mount (disabled by prefers-reduced-motion) — no timers, no re-renders.
 */
export function FidsReadout({ value, className, variant = "classic", flip = false }: { value: string; className?: string; variant?: FidsVariant; flip?: boolean }) {
  return <span aria-label={value} className={cn("fids-readout", variant === "board" && "fids-board", flip && "fids-flip", className)}>
    <span aria-hidden="true" className="inline-flex gap-0.5">{Array.from(value).map((character, index) => <span key={index} className="fids-character" style={flip ? { "--fids-i": index } as CSSProperties : undefined}>{character === " " ? " " : character}</span>)}</span>
  </span>;
}
