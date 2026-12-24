import { Bug, CircleHelp, Lightbulb } from "lucide-react";
import { t } from "../i18n.ts";
import type { FeedbackKind } from "../types.ts";

const icons = { bug: Bug, idea: Lightbulb, question: CircleHelp };
const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Choose what a report is: a bug, an idea or a question. */
export function KindPicker({
  value,
  kinds,
  onChange,
  disabled,
}: {
  value: FeedbackKind;
  kinds: FeedbackKind[];
  onChange(kind: FeedbackKind): void;
  disabled?: boolean;
}) {
  if (kinds.length < 2) return null;
  return (
    <div role="radiogroup" aria-label={t("kind.label")} className="flex gap-1.5">
      {kinds.map((kind, index) => {
        const Icon = icons[kind];
        return (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={kind === value}
            // One tab stop; the arrow keys move between the kinds.
            tabIndex={kind === value ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(kind)}
            onKeyDown={(event) => {
              const step = STEPS[event.key];
              if (!step) return;
              event.preventDefault();
              const next = (index + step + kinds.length) % kinds.length;
              onChange(kinds[next]!);
              (event.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
            }}
            className="relative isolate inline-flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 px-1 text-[15px] leading-5 font-semibold text-foreground outline-none before:absolute before:inset-0 before:-z-1 before:cut-corner before:rounded-field before:bg-muted before:transition-colors hover:before:bg-border focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default aria-checked:text-primary-foreground aria-checked:before:bg-primary forced-colors:border forced-colors:before:hidden forced-colors:aria-checked:bg-[Highlight] forced-colors:aria-checked:text-[HighlightText] forced-colors:aria-checked:forced-color-adjust-none max-[359px]:gap-1 max-[359px]:text-[14px] [&_svg]:size-[18px] [&_svg]:shrink-0"
          >
            <Icon aria-hidden="true" />
            {t(`kind.${kind}`)}
          </button>
        );
      })}
    </div>
  );
}
