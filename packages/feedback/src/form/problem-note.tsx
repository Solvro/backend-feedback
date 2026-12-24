import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../lib/utils.ts";
import { useFocusOn } from "./hooks.ts";

/** A message next to what it concerns. Focus moves to it once, which also reads it out. */
export function ProblemNote({
  turn,
  children,
  id,
  className,
}: {
  turn: number;
  children: ReactNode;
  id?: string;
  className?: string;
}) {
  const ref = useFocusOn<HTMLDivElement>(turn);
  return (
    <div
      ref={ref}
      id={id}
      role="alert"
      tabIndex={-1}
      data-problem=""
      className={cn(
        "flex scroll-m-4 gap-2.5 cut-corner rounded-field bg-destructive/12 py-3 pr-4 pl-3.5 text-[15px] leading-[22px] text-foreground outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-destructive",
        className,
      )}
    >
      <CircleAlert aria-hidden="true" className="mt-px size-5 shrink-0 text-destructive" />
      <div className="min-w-0 wrap-anywhere">{children}</div>
    </div>
  );
}
