import { Check, Copy, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SentReport } from "../client.ts";
import { t } from "../i18n.ts";
import type { FormController } from "./controller.ts";
import { useFocusOn } from "./hooks.ts";
import { Button } from "./ui/button.tsx";
import { DialogTitle } from "./ui/dialog.tsx";

type Copied = "no" | "yes" | "failed";

function useCopy(text: string, select: () => void): [Copied, () => Promise<void>] {
  const [copied, setCopied] = useState<Copied>("no");
  return [
    copied,
    async () => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied("yes");
      } catch {
        // No permission or no secure connection: select it, so that copying takes one key press.
        setCopied("failed");
        select();
      }
    },
  ];
}

/** Stays until it is closed: the number and the link are shown nowhere else. */
export function SentView({
  sent,
  link,
  linkLost,
  earlier,
  controller,
}: SentReport & { controller: FormController }) {
  const title = useFocusOn<HTMLHeadingElement>(sent);
  const number = useRef<HTMLElement>(null);
  const direct = sent.state === "publishing";
  const [copied, copy] = useCopy(sent.number, () => {
    const range = document.createRange();
    range.selectNodeContents(number.current!);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });

  return (
    <div className="overflow-y-auto px-5 pt-9 pb-[max(20px,env(safe-area-inset-bottom))] sm:px-8 sm:pt-10 sm:pb-8">
      <svg viewBox="0 0 72 48" className="mb-6 h-12 w-[72px]" fill="none" aria-hidden="true">
        <path
          d="M6 20 28 42 66 4"
          pathLength="1"
          strokeDasharray="1"
          strokeWidth="8"
          className="animate-stroke stroke-primary motion-reduce:animate-none"
        />
        <path
          d="M20 14 29 23 48 4"
          pathLength="1"
          strokeDasharray="1"
          strokeWidth="5"
          className="animate-stroke stroke-spark motion-reduce:animate-none"
          style={{ animationDelay: "0.2s" }}
        />
      </svg>
      <DialogTitle ref={title} tabIndex={-1} className="text-[22px]">
        {t("sent.title")}
      </DialogTitle>
      <p className="mt-2 text-base leading-6 text-muted-foreground">
        {t(direct ? "sent.text.direct" : "sent.text")}
      </p>
      {earlier && (
        <div className="mt-4 border-l-4 border-spark bg-muted px-3.5 py-3" data-earlier="">
          <p className="text-[15px] leading-[22px] font-semibold">{t("sent.earlier")}</p>
          {earlier.link ? (
            <PrivateLink link={earlier.link} open={t("sent.earlier.open")}>
              <p className="mt-1.5 text-[15px] leading-[22px]">{t("sent.earlier.link")}</p>
            </PrivateLink>
          ) : (
            <p className="mt-1.5 text-[15px] leading-[22px]">{t("sent.earlier.ask")}</p>
          )}
        </div>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-y border-border py-4">
        <p>
          <span className="block text-sm leading-5 text-muted-foreground">{t("sent.number")}</span>
          <strong
            ref={number}
            data-report-number=""
            className="text-[22px] leading-8 font-bold tracking-wide whitespace-nowrap tabular-nums select-all max-[359px]:text-lg"
          >
            {sent.number}
          </strong>
        </p>
        <Button variant="outline" onClick={() => void copy()}>
          {copied === "yes" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {t(copied === "yes" ? "sent.copied" : "sent.copy")}
        </Button>
        <p role="status" className="w-full text-sm empty:hidden">
          {copied === "failed" ? t("sent.select") : ""}
        </p>
      </div>
      {link && (
        <div className="border-b border-border py-4" data-private-link="">
          <PrivateLink link={link} open={t("sent.link.open")}>
            <p className="text-[15px] leading-[22px]">{t("sent.link.text")}</p>
            <p className="mt-1.5 text-sm leading-5 text-muted-foreground">
              {t("sent.link.withdraw")}
            </p>
          </PrivateLink>
        </div>
      )}
      {linkLost && (
        <p className="border-b border-border py-4 text-[15px] leading-[22px]" data-link-lost="">
          {t("sent.link.lost")}
        </p>
      )}
      <Button className="mt-6 w-full sm:w-auto" onClick={() => controller.close()}>
        {t("sent.close")}
      </Button>
    </div>
  );
}

/** Whoever has it can withdraw the report, so it is not written out unless copying fails. */
function PrivateLink({
  link,
  open,
  children,
}: {
  link: string;
  open: string;
  children: ReactNode;
}) {
  const field = useRef<HTMLInputElement>(null);
  const select = () => {
    field.current?.focus();
    field.current?.select();
  };
  const [copied, copy] = useCopy(link, select);
  // The field appears only now, so there was nothing to select yet.
  useEffect(() => {
    if (copied === "failed") select();
  }, [copied]);
  return (
    <>
      {children}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-sm font-semibold text-primary underline decoration-1 underline-offset-4 outline-none hover:decoration-2 focus-visible:outline-3 focus-visible:outline-ring"
        >
          {open}
          <ExternalLink aria-hidden="true" className="size-4 shrink-0" />
        </a>
        <Button variant="outline" onClick={() => void copy()}>
          {copied === "yes" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {t(copied === "yes" ? "sent.copied" : "sent.link.copy")}
        </Button>
        {copied === "failed" && (
          <input
            ref={field}
            readOnly
            value={link}
            aria-label={t("sent.link.field")}
            className="min-h-11 w-full rounded-field border-[1.5px] border-input bg-background px-3 text-base text-foreground outline-none focus-visible:outline-3 focus-visible:outline-ring"
          />
        )}
        <p role="status" className="w-full text-sm empty:hidden">
          {copied === "failed" ? t("sent.link.select") : ""}
        </p>
      </div>
    </>
  );
}
