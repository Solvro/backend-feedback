import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

/**
 * shadcn/ui dialog on Base UI: a sheet from the bottom on phones, a dialog on larger screens.
 * `--keyboard` and `--visible` follow the on-screen keyboard; see `useVisibleArea`.
 */
export function DialogContent({
  children,
  container,
  wide,
  className,
  onBackdrop,
  ...props
}: DialogPrimitive.Popup.Props & {
  children: ReactNode;
  container: HTMLElement;
  wide?: boolean;
  className?: string;
  onBackdrop(): void;
}) {
  return (
    <DialogPrimitive.Portal container={container}>
      <div
        data-slot="dialog-overlay"
        className="fixed inset-0 z-2147483001 animate-veil touch-none bg-veil motion-reduce:animate-none"
        onClick={onBackdrop}
      />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        aria-modal="true"
        className={cn(
          "group/dialog fixed inset-x-0 bottom-(--keyboard,0px) z-2147483002 mx-auto flex max-h-[calc(var(--visible,100dvh)-12px)] animate-sheet flex-col drop-shadow-sheet outline-none motion-reduce:animate-none",
          "sm:top-0 sm:bottom-0 sm:my-auto sm:h-fit sm:max-h-[calc(var(--visible,100dvh)-48px)] sm:animate-pop",
          wide ? "sm:max-w-[min(1080px,calc(100vw-48px))]" : "sm:max-w-[520px]",
          className,
        )}
        {...props}
      >
        {/* The stroke next to the cut corner, as in the Solvro mark. */}
        <span
          aria-hidden="true"
          className="absolute top-[3px] left-[3px] h-1 w-[26px] origin-center translate-x-[-5px] translate-y-[5px] -rotate-45 bg-spark"
        />
        <div className="flex min-h-0 flex-1 cut-sheet flex-col overflow-hidden rounded-t-[20px] bg-background sm:rounded-[20px]">
          {children}
        </div>
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ children, back }: { children: ReactNode; back?: ReactNode }) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex items-center pt-3 pr-2 sm:pt-4 sm:pr-3",
        back ? "gap-1 pl-1.5 sm:pl-3.5" : "justify-between gap-3 pl-5 sm:pl-7",
      )}
    >
      {back}
      {children}
    </div>
  );
}

export function DialogTitle({
  className,
  ...props
}: DialogPrimitive.Title.Props & { className?: string }) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-xl leading-7 font-bold tracking-[-0.01em] outline-none", className)}
      {...props}
    />
  );
}

export const Dialog = DialogPrimitive.Root;
