import { Check, Eye, MapPin, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { tn } from "../counted.ts";
import { t } from "../i18n.ts";
import type { FormController, Picture, Spot, State } from "./controller.ts";
import { ProblemNote } from "./problem-note.tsx";
import { Button } from "./ui/button.tsx";

export const hiddenText = (count: number) =>
  count ? tn("picture.hidden", count) : t("picture.hidden.none");

/** Added pictures and places. A picture has to be opened before the report can be sent. */
export function PictureList({
  state,
  controller,
  problemText,
}: {
  state: State;
  controller: FormController;
  problemText(): string;
}) {
  const { pictures, spots, problem, focus } = state;
  const loose = spots.filter((spot) => !spot.picture);
  if (!pictures.length && !loose.length) return null;
  return (
    <ul aria-label={t("picture.list")} className="flex flex-col gap-2">
      {pictures.map((picture, index) => (
        <PictureRow
          key={picture.key}
          picture={picture}
          number={index + 1}
          spot={spots.find((spot) => spot.picture === picture.key)}
          controller={controller}
          disabled={state.sending !== "no"}
          focused={focus.on === "picture" && focus.key === picture.key}
          problem={
            problem?.place === `picture:${picture.key}` ? (
              <ProblemNote turn={problem.turn} className="mt-2">
                {problemText()}
              </ProblemNote>
            ) : null
          }
        />
      ))}
      {loose.map((spot) => (
        <li
          key={spot.key}
          className="flex items-center gap-2 rounded-field border border-border pl-3 text-[15px]"
        >
          <MapPin aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 wrap-anywhere">
            {t("spot.label", { what: spot.what })}
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("spot.remove", { what: spot.what })}
            onClick={() => controller.removeSpot(spot.key)}
          >
            <X aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

function PictureRow({
  picture,
  number,
  spot,
  controller,
  disabled,
  focused,
  problem,
}: {
  picture: Picture;
  number: number;
  spot: Spot | undefined;
  controller: FormController;
  disabled: boolean;
  focused: boolean;
  problem: React.ReactNode;
}) {
  const open = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focused) return;
    open.current?.focus({ preventScroll: true });
    open.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);

  return (
    <li data-picture={picture.origin}>
      <div
        className={`flex items-stretch rounded-field border-[1.5px] ${picture.seen ? "border-border" : "border-primary"}`}
      >
        <button
          ref={open}
          type="button"
          disabled={disabled}
          onClick={() => controller.openPicture(picture.key)}
          className="group/open flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-field p-2 text-left outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <img
            src={picture.url}
            alt=""
            className="h-16 w-20 shrink-0 rounded-sm border border-border bg-muted object-cover object-top"
          />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[15px] leading-5 font-semibold wrap-anywhere">
              {number}. {t(picture.origin === "page" ? "picture.page" : "picture.file")}
            </span>
            {spot && (
              <span className="line-clamp-2 text-sm leading-[18px] text-muted-foreground wrap-anywhere">
                {spot.what}
              </span>
            )}
            <span className="text-sm leading-[18px] text-muted-foreground">
              {hiddenText(picture.hidden)}
            </span>
            <span
              className={`flex items-center gap-1.5 text-sm leading-5 font-semibold ${picture.seen ? "text-muted-foreground" : "text-primary underline underline-offset-3"}`}
            >
              {picture.seen ? (
                <Check aria-hidden="true" className="size-4 shrink-0" />
              ) : (
                <Eye aria-hidden="true" className="size-4 shrink-0" />
              )}
              {t(picture.seen ? "picture.again" : "picture.open")}
            </span>
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label={t("picture.remove", { number })}
          onClick={() => controller.removePicture(picture.key)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {picture.origin === "file" && !picture.seen && (
        <p className="mt-1.5 text-sm leading-5 text-muted-foreground">{t("picture.unmasked")}</p>
      )}
      {problem}
    </li>
  );
}
