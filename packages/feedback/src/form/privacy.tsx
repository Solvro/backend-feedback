import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n.ts";
import { GONE } from "../page.ts";
import type { FeedbackPerson, Report, ReportDetails } from "../types.ts";
import type { FormController, State } from "./controller.ts";
import { Switch } from "./ui/switch.tsx";

function SwitchLine({
  checked,
  onChange,
  disabled,
  children,
  hint,
}: {
  checked: boolean;
  onChange(value: boolean): void;
  disabled: boolean;
  children: ReactNode;
  hint?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-4 py-2.5">
      <div className="min-w-0 flex-1 text-[15px] leading-[22px]">
        <label
          id={id}
          className="cursor-pointer wrap-anywhere"
          onClick={() => !disabled && onChange(!checked)}
        >
          {children}
        </label>
        {hint}
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-labelledby={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
    </div>
  );
}

function personText({ id, name, email }: FeedbackPerson): string | undefined {
  if (name && email) return t("person.both", { name, email });
  if (email) return t("person.email", { email });
  if (name) return t("person.name", { name });
  return id ? t("person.id", { id }) : undefined;
}

/** Who is writing and what goes along. Both switches are off every time. */
export function Privacy({ state, controller }: { state: State; controller: FormController }) {
  const { person, details } = controller.shell.options;
  const disabled = state.sending !== "no";
  const [open, setOpen] = useState(false);
  const panel = useId();
  const shown = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) shown.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const question = state.kind === "question";
  const text = person && personText(person);
  const unanswerable = question && !(person?.email && state.sharePerson);

  return (
    <div className="divide-y divide-border">
      {text ? (
        <div>
          <SwitchLine
            checked={state.sharePerson}
            onChange={(value) => controller.setSharePerson(value)}
            disabled={disabled}
            hint={
              person.id && (person.name || person.email) ? (
                <span className="block text-sm leading-5 text-muted-foreground">
                  {t("person.withId")}
                </span>
              ) : undefined
            }
          >
            {text}
          </SwitchLine>
          {unanswerable && person.email && <Needed>{t("person.needed")}</Needed>}
        </div>
      ) : (
        person === null &&
        question && (
          <div className="pt-2.5">
            <Needed>{t("person.signIn")}</Needed>
          </div>
        )
      )}
      {details && (
        <div>
          <SwitchLine
            checked={state.shareDetails}
            onChange={(value) => controller.setShareDetails(value)}
            disabled={disabled}
          >
            {t("details.add")}
          </SwitchLine>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panel}
            onClick={() => {
              if (!open) controller.showDetails();
              setOpen(!open);
            }}
            className="-mt-2.5 inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-sm text-[15px] text-primary underline decoration-1 underline-offset-4 outline-none hover:decoration-2 focus-visible:outline-3 focus-visible:outline-ring"
          >
            {t(open ? "details.hide" : "details.show")}
            <ChevronDown
              aria-hidden="true"
              className={`size-4 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
            />
          </button>
          <div id={panel} ref={shown} hidden={!open}>
            {open && state.details && <DetailsView details={state.details} />}
          </div>
        </div>
      )}
      {state.page && <PageLine page={state.page} />}
    </div>
  );
}

/** Goes along with every report, so it is shown without asking and exactly as it is sent. */
function PageLine({ page: { url, title } }: { page: Report["page"] }) {
  return (
    <div className="py-2.5 text-sm leading-5 text-muted-foreground" data-page="">
      <p>{t("page.sent")}</p>
      {title && (
        <p className="wrap-anywhere text-foreground" data-page-title="">
          {title}
        </p>
      )}
      <p className="wrap-anywhere text-foreground" data-page-url="">
        {url}
      </p>
      {`${url} ${title}`.includes(GONE) && <p className="mt-1">{t("page.gone")}</p>}
    </div>
  );
}

const Needed = ({ children }: { children: ReactNode }) => (
  <p className="mb-2.5 cut-corner rounded-field bg-muted py-2.5 pr-4 pl-3.5 text-[15px] leading-[22px] font-semibold">
    {children}
  </p>
);

type Row = [label: string, value: ReactNode, name: string];

/** Every value of the object that will be sent, in words. Nothing is left out. */
function DetailsView({ details }: { details: ReportDetails }) {
  const { window: size, errors, values } = details;
  const rows: Row[] = [];
  const add = (name: keyof ReportDetails, value: ReactNode) => {
    if (value !== undefined) rows.push([t(`details.${name}`), value, name]);
  };
  add("browser", details.browser);
  add("system", details.system);
  add("language", details.language);
  add("window", size && `${size.width} × ${size.height}`);
  add("pixel_density", details.pixel_density);
  add(
    "online",
    details.online === undefined ? undefined : t(details.online ? "details.yes" : "details.no"),
  );
  add(
    "values",
    values && (
      <ul>
        {Object.entries(values).map(([name, value]) => (
          <li key={name}>
            {name}:{" "}
            {typeof value === "boolean" ? t(value ? "details.yes" : "details.no") : String(value)}
          </li>
        ))}
      </ul>
    ),
  );
  add("values_missing", details.values_missing && t("details.values_missing.text"));
  add(
    "errors",
    errors?.length ? (
      <ol className="flex flex-col gap-2">
        {errors.map(({ time, message, place }, index) => (
          <li key={index}>
            <span className="block text-muted-foreground">
              <time>{time}</time>
              {place && <span className="ml-2">{place}</span>}
            </span>
            {message}
          </li>
        ))}
      </ol>
    ) : (
      t("details.errors.none")
    ),
  );
  add("errors_dropped", details.errors_dropped);
  return (
    <div className="mb-3 rounded-field bg-muted p-3 text-sm leading-5" data-details="">
      <p className="mb-2 text-muted-foreground">{t("details.intro")}</p>
      {/* eslint-disable-next-line -- a scrolling area must be reachable by keyboard */}
      <div
        tabIndex={0}
        role="group"
        aria-label={t("details.add")}
        className="max-h-56 overflow-y-auto rounded-sm outline-none focus-visible:outline-3 focus-visible:outline-ring"
      >
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 max-[359px]:grid-cols-1">
          {rows.map(([label, value, name]) => (
            <div key={name} className="contents" data-detail={name}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
