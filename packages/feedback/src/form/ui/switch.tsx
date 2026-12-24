import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "../../lib/utils.ts";

/** shadcn/ui switch on Base UI. The visible track is 28 px high inside a 44 px target. */
export function Switch({
  className,
  ...props
}: SwitchPrimitive.Root.Props & { className?: string }) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "group/switch relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border-[1.5px] border-input bg-background transition-colors outline-none before:absolute before:-inset-x-2 before:-inset-y-[9.5px] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring data-checked:border-primary data-checked:bg-primary forced-colors:data-checked:bg-[Highlight]",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-5 translate-x-[3px] rounded-full bg-input transition-transform data-checked:translate-x-[22px] data-checked:bg-primary-foreground forced-colors:bg-[ButtonText] forced-colors:data-checked:bg-[HighlightText]"
      />
    </SwitchPrimitive.Root>
  );
}
