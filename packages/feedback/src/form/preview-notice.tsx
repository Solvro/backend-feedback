import { ExternalLink, GitPullRequest } from "lucide-react";
import { t } from "../i18n.ts";
import { outcomeOf } from "../outcome.ts";
import type { State } from "./controller.ts";

export function PreviewNotice({ state }: { state: State }) {
  const { config, preview } = state;
  if (!config.preview) return null;
  const title = preview?.title;
  return (
    <div className="flex items-start gap-3 rounded-field bg-muted px-3.5 py-3 text-[15px] leading-[22px]">
      <GitPullRequest aria-hidden="true" className="mt-px size-5 shrink-0 text-primary" />
      <div className="min-w-0">
        <p className="font-semibold">{t("preview.badge", { number: config.preview.number })}</p>
        {preview && title && (
          <a
            href={preview.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("preview.open", { title })}
            className="flex min-h-6 items-center gap-1.5 rounded-sm text-primary underline decoration-1 underline-offset-3 outline-none hover:decoration-2 focus-visible:outline-3 focus-visible:outline-ring"
          >
            <span className="truncate">{title}</span>
            <ExternalLink aria-hidden="true" className="size-4 shrink-0" />
          </a>
        )}
        {/* Attaching a picture can change it, and that has to be heard too. */}
        <p role="status">{t(`preview.${outcomeOf(state)}`)}</p>
      </div>
    </div>
  );
}
