import { Crosshair, ImagePlus, ScanLine } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { tn } from "../counted.ts";
import { t } from "../i18n.ts";
import type { FormController, State } from "./controller.ts";
import { useFocusOn, useGrowing } from "./hooks.ts";
import { ProblemNote } from "./problem-note.tsx";
import { Working } from "./working.tsx";

/** The text and, joined to it, the three ways to add a picture. */
export function Composer({
  state,
  controller,
  problemText,
}: {
  state: State;
  controller: FormController;
  problemText(): string;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const { kind, message, problem, config, work, sending, focus } = state;
  const limit = config.limits.message_length;
  const left = limit - [...message.trim()].length;
  const wrong = problem?.place === "message" ? problem : undefined;
  const full = !controller.hasRoom();
  const busy = Boolean(work);
  const locked = sending !== "no";
  useGrowing(field, message);

  useEffect(() => {
    if (focus.on === "message") {
      const end = field.current?.value.length ?? 0;
      field.current?.focus({ preventScroll: true });
      field.current?.setSelectionRange(end, end);
    } else if (focus.on === "add") {
      // Back to the tool that was used, or to the first one that works.
      const find = (name: string) =>
        tools.current?.querySelector<HTMLElement>(`button${name}:not(:disabled)`);
      ((focus.key && find(`[data-tool=${focus.key}]`)) || (find("") ?? field.current))?.focus({
        preventScroll: true,
      });
    }
  }, [focus]);

  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-[17px] leading-6 font-semibold">
        {t(`message.${kind}`)}
      </label>
      <div className="overflow-clip rounded-field border-[1.5px] border-input bg-background focus-within:has-[textarea:focus]:border-primary focus-within:has-[textarea:focus]:ring-3 focus-within:has-[textarea:focus]:ring-ring/35 has-[textarea[aria-invalid=true]]:border-destructive">
        <textarea
          ref={field}
          id={id}
          value={message}
          readOnly={locked}
          required
          aria-invalid={wrong ? true : undefined}
          aria-describedby={
            `${wrong ? `${id}-problem` : ""} ${left < 500 ? `${id}-left` : ""}`.trim() || undefined
          }
          placeholder={t(`message.${kind}.hint`)}
          onChange={(event) => controller.setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          className="block field-sizing-content max-h-[max(120px,calc(var(--visible,100dvh)*0.36))] min-h-[116px] w-full resize-none overflow-y-auto bg-transparent px-3.5 py-3 text-base leading-6 text-foreground outline-none placeholder:text-muted-foreground"
        />
        {left < 500 && (
          <p
            id={`${id}-left`}
            className={`px-3.5 pb-2 text-sm ${left < 0 ? "font-semibold text-destructive" : "text-muted-foreground"}`}
          >
            {left < 0 ? tn("message.over", -left) : tn("message.left", left)}
          </p>
        )}
        <div
          ref={tools}
          role="group"
          aria-label={t("add.label")}
          className="border-t border-border bg-muted"
        >
          {work ? (
            <WorkLine work={work} controller={controller} />
          ) : (
            <div className="grid auto-cols-fr grid-flow-col divide-x divide-border">
              <Tool
                icon={<ScanLine />}
                disabled={full || busy || locked}
                onClick={() => void controller.capture()}
              >
                {t("add.page")}
              </Tool>
              {!controller.shell.lifted && (
                <Tool
                  data-tool="point"
                  icon={<Crosshair />}
                  disabled={full || busy || locked}
                  onClick={() => controller.startPointing()}
                >
                  {t("add.point")}
                </Tool>
              )}
              <Tool
                icon={<ImagePlus />}
                disabled={full || busy || locked}
                onClick={() => files.current?.click()}
              >
                {t("add.file")}
              </Tool>
            </div>
          )}
          <input
            ref={files}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              const chosen = [...(event.target.files ?? [])];
              // The same file can be chosen again after it was removed.
              event.target.value = "";
              if (chosen.length) void controller.addFiles(chosen);
            }}
          />
        </div>
      </div>
      {wrong && (
        <ProblemNote id={`${id}-problem`} turn={wrong.turn} className="mt-2">
          {problemText()}
        </ProblemNote>
      )}
      {full && (
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          {t("add.full", { limit: config.limits.pictures })}
        </p>
      )}
    </div>
  );
}

function WorkLine({
  work,
  controller,
}: {
  work: NonNullable<State["work"]>;
  controller: FormController;
}) {
  // The pressed button has just disappeared, so focus moves to what can be done now.
  const cancel = useFocusOn<HTMLButtonElement>(work);
  return (
    <div className="flex min-h-14 items-center justify-between gap-3 pl-3.5">
      <span role="status" className="flex items-center gap-2.5 text-[15px]">
        <Working />
        {t(work === "capturing" ? "add.capturing" : "add.preparing")}
      </span>
      <button
        ref={cancel}
        type="button"
        onClick={() => controller.cancel()}
        className="min-h-11 cursor-pointer rounded-sm px-3.5 text-[15px] font-semibold text-primary underline underline-offset-4 outline-none focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ring"
      >
        {t("add.cancel")}
      </button>
    </div>
  );
}

function Tool({
  icon,
  children,
  ...props
}: { icon: ReactNode; children: ReactNode } & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      className="flex min-h-14 cursor-pointer flex-col items-center justify-center gap-1 px-1 py-2 text-sm leading-[18px] font-medium text-foreground outline-none hover:bg-border focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ring disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent sm:min-h-12 sm:flex-row sm:gap-2 [&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-primary disabled:[&_svg]:text-muted-foreground"
      {...props}
    >
      {icon}
      {children}
    </button>
  );
}
