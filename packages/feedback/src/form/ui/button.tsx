import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { MouseEvent } from "react";
import { cn } from "../../lib/utils.ts";

/** shadcn/ui button on Base UI, with 44 px targets and the cut corner on the main action. */
const buttonVariants = cva(
  "group/button relative inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 text-[15px] leading-5 font-semibold outline-none select-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring data-disabled:cursor-default data-disabled:opacity-55 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5",
  {
    variants: {
      variant: {
        default:
          "isolate px-7 text-primary-foreground before:absolute before:inset-0 before:-z-1 before:cut-corner before:rounded-field before:bg-primary before:transition-colors hover:not-data-disabled:before:bg-primary-strong forced-colors:rounded-field forced-colors:border",
        outline:
          "rounded-field border-[1.5px] border-input bg-background px-4 text-foreground hover:bg-muted",
        ghost: "rounded-field px-3 text-foreground hover:bg-muted",
        link: "rounded-sm text-primary underline decoration-1 underline-offset-4 hover:decoration-2",
        destructive: "rounded-field px-3 text-destructive hover:bg-muted",
      },
      size: { default: "", icon: "w-11 px-0" },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

const ignore = (event: MouseEvent) => event.preventDefault();

export function Button({
  className,
  variant,
  size,
  disabled,
  focusableWhenDisabled,
  ...props
}: ButtonPrimitive.Props & { className?: string } & VariantProps<typeof buttonVariants>) {
  // Base UI keeps every key from the dialog while such a button has focus, also Escape.
  const state =
    disabled && focusableWhenDisabled
      ? { "aria-disabled": true, "data-disabled": "", onClick: ignore }
      : { disabled };
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
      {...state}
    />
  );
}
