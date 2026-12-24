import { ArrowLeft, Check, Plus, SquareDashed, Trash2, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { FormController, Picture, State } from "../form/controller.ts";
import { useFocusOn } from "../form/hooks.ts";
import { hiddenText } from "../form/picture-list.tsx";
import { Button } from "../form/ui/button.tsx";
import { DialogHeader, DialogTitle } from "../form/ui/dialog.tsx";
import { t } from "../i18n.ts";
import { COVER } from "./color.ts";
import { burnCovers, type Cover } from "./prepare.ts";

const between = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));
/** In pixels on the screen: a line of text and the room around it. A straight drag along a word
 * would otherwise leave a hairline that counts as a cover and hides nothing. */
const SMALLEST = 24;

/** Fractions of the picture's sides, from 0 to 1. */
type Point = Pick<Cover, "x" | "y">;

/** The exact file that will be sent, and the tool to cover more of it. */
export default function PictureView({
  state,
  controller,
}: {
  state: State;
  controller: FormController;
}) {
  const picture = state.pictures.find(({ key }) => key === state.opened);
  const [covering, setCovering] = useState(false);
  if (!picture) return null;
  const number = state.pictures.indexOf(picture) + 1;
  return covering ? (
    <CoverTool
      picture={picture}
      number={number}
      onCancel={() => setCovering(false)}
      onDone={async (covers) => {
        if (covers.length) {
          const blob = await burnCovers(picture.blob, covers, COVER);
          controller.replacePicture(picture.key, blob, covers.length);
          controller.announce(t("cover.saved"));
        }
        setCovering(false);
      }}
    />
  ) : (
    <Preview
      picture={picture}
      number={number}
      controller={controller}
      onCover={() => setCovering(true)}
    />
  );
}

function Preview({
  picture,
  number,
  controller,
  onCover,
}: {
  picture: Picture;
  number: number;
  controller: FormController;
  onCover(): void;
}) {
  const title = useFocusOn<HTMLHeadingElement>("opened");
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <DialogHeader
        back={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("view.back")}
            onClick={() => controller.closePicture()}
          >
            <ArrowLeft aria-hidden="true" />
          </Button>
        }
      >
        <DialogTitle ref={title} tabIndex={-1}>
          {t("view.title")}
        </DialogTitle>
      </DialogHeader>
      <div className="px-5 pt-1 pb-3 text-[15px] leading-[22px] sm:px-7">
        <p>
          <strong className="font-semibold">{hiddenText(picture.hidden)}.</strong>{" "}
          {t(picture.origin === "file" ? "picture.unmasked" : "view.check")}
        </p>
        {picture.cautious && <p className="text-muted-foreground">{t("view.cautious")}</p>}
        {picture.missing > 0 && <p className="text-muted-foreground">{t("view.missing")}</p>}
      </div>
      <div
        tabIndex={0}
        role="group"
        aria-label={t("picture.name", { number })}
        className="min-h-32 flex-1 overflow-y-auto border-y border-border bg-muted outline-none focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ring"
      >
        <img
          key={picture.url}
          src={picture.url}
          alt={t("view.alt", { number })}
          data-exact-picture=""
          onLoad={() => controller.markSeen(picture.key)}
          className="mx-auto block h-auto max-w-full"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 px-5 pt-3 pb-[max(14px,env(safe-area-inset-bottom))] sm:px-7 sm:pb-5">
        <Button variant="destructive" onClick={() => controller.removePicture(picture.key)}>
          <Trash2 aria-hidden="true" />
          {t("view.remove")}
        </Button>
        <Button variant="outline" onClick={onCover} className="flex-1 sm:ml-auto sm:flex-none">
          <SquareDashed aria-hidden="true" />
          {t("view.cover")}
        </Button>
        <Button onClick={() => controller.closePicture()} className="max-sm:w-full">
          <Check aria-hidden="true" />
          {t("view.continue")}
        </Button>
      </div>
    </div>
  );
}

/** Drag, tap or use the keyboard to place covers; "Done" paints them into the file. */
function CoverTool({
  picture,
  number,
  onCancel,
  onDone,
}: {
  picture: Picture;
  number: number;
  onCancel(): void;
  onDone(covers: Cover[]): Promise<void>;
}) {
  const [covers, setCovers] = useState<Cover[]>([]);
  const [draft, setDraft] = useState<Cover>();
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState("");
  const stage = useRef<HTMLDivElement>(null);
  const start = useRef<Point>(undefined);
  const title = useFocusOn<HTMLHeadingElement>("covering");
  const focusLast = useRef(false);

  useEffect(() => {
    if (!focusLast.current) return;
    focusLast.current = false;
    const placed = stage.current?.querySelectorAll<HTMLElement>("[data-cover]");
    placed?.[placed.length - 1]?.focus();
  }, [covers]);

  const at = (event: PointerEvent): Point => {
    const box = stage.current!.getBoundingClientRect();
    return {
      x: between(0, (event.clientX - box.left) / box.width, 1),
      y: between(0, (event.clientY - box.top) / box.height, 1),
    };
  };
  /** The smallest useful cover, as fractions of the picture. */
  const least = () => {
    const box = stage.current!.getBoundingClientRect();
    return { width: Math.min(1, SMALLEST / box.width), height: Math.min(1, SMALLEST / box.height) };
  };
  /** The cover with these two points in opposite corners, whichever way it was drawn. A thin one
   * grows to both sides of the line. */
  const coverSpanning = (from: Point, to: Point): Cover => {
    const small = least();
    const width = Math.max(small.width, Math.abs(from.x - to.x));
    const height = Math.max(small.height, Math.abs(from.y - to.y));
    return {
      width,
      height,
      x: between(0, (from.x + to.x - width) / 2, 1 - width),
      y: between(0, (from.y + to.y - height) / 2, 1 - height),
    };
  };
  const add = (cover: Cover) => {
    setCovers((all) => [...all, cover]);
    setSaid(t("cover.added"));
  };
  /** A cover of a useful size around a point, for a tap and for the keyboard. */
  const placeAt = (x: number, y: number): Cover => {
    const box = stage.current!.getBoundingClientRect();
    const width = Math.min(0.5, 120 / box.width);
    const height = Math.min(0.5, 32 / box.height);
    return {
      width,
      height,
      x: between(0, x - width / 2, 1 - width),
      y: between(0, y - height / 2, 1 - height),
    };
  };
  const change = (index: number, next: Cover | undefined) =>
    setCovers((all) => all.flatMap((cover, place) => (place === index ? (next ?? []) : cover)));

  function onKey(event: React.KeyboardEvent, index: number) {
    const cover = covers[index]!;
    const box = stage.current!.getBoundingClientRect();
    const step = event.altKey ? 1 : 10;
    const [dx, dy] =
      {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      }[event.key] ?? [];
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      change(index, undefined);
      setSaid(t("cover.undone"));
      title.current?.focus();
      return;
    }
    if (dx === undefined || dy === undefined) return;
    event.preventDefault();
    const x = dx / box.width;
    const y = dy / box.height;
    const small = least();
    const next = event.shiftKey
      ? {
          ...cover,
          width: between(small.width, cover.width + x, 1 - cover.x),
          height: between(small.height, cover.height + y, 1 - cover.y),
        }
      : {
          ...cover,
          x: between(0, cover.x + x, 1 - cover.width),
          y: between(0, cover.y + y, 1 - cover.height),
        };
    change(index, next);
    setSaid(position(next));
  }

  const percent = (value: number) => Math.round(value * 100);
  const position = (cover: Cover) =>
    t("cover.position", {
      left: percent(cover.x),
      top: percent(cover.y),
      width: percent(cover.width),
      height: percent(cover.height),
    });
  const look = (cover: Cover) => ({
    left: `${cover.x * 100}%`,
    top: `${cover.y * 100}%`,
    width: `${cover.width * 100}%`,
    height: `${cover.height * 100}%`,
    background: COVER,
  });
  const undo = () => {
    if (!covers.length) return;
    setCovers(covers.slice(0, -1));
    setSaid(t("cover.undone"));
  };

  return (
    <div
      // Whatever does not fit a very low window can be scrolled to.
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        } else if (event.key.toLowerCase() === "z" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          undo();
        }
      }}
    >
      <DialogHeader>
        <DialogTitle ref={title} tabIndex={-1} aria-describedby="cover-help" className="py-2">
          {t("cover.title")}
        </DialogTitle>
        <Button variant="ghost" onClick={onCancel}>
          {t("cover.cancel")}
        </Button>
      </DialogHeader>
      <div
        id="cover-help"
        className="px-5 pt-1 pb-3 text-[15px] leading-[22px] sm:px-7 [@media(max-height:519px)]:sr-only"
      >
        <p>{t("cover.help")}</p>
        <p className="text-sm text-muted-foreground max-sm:sr-only">{t("cover.keys")}</p>
      </div>
      <div className="flex flex-[1_0_auto] items-center justify-center border-y border-border bg-muted">
        <div
          ref={stage}
          data-cover-stage=""
          className="relative cursor-crosshair touch-none select-none"
          onPointerDown={(event) => {
            if (event.button !== 0 || (event.target as Element).closest("[data-cover]")) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            start.current = at(event);
          }}
          onPointerMove={(event) => {
            if (start.current) setDraft(coverSpanning(start.current, at(event)));
          }}
          onPointerUp={(event) => {
            if (!start.current) return;
            const end = at(event);
            const { x, y } = start.current;
            const box = event.currentTarget.getBoundingClientRect();
            const tap = Math.abs(end.x - x) * box.width < 6 && Math.abs(end.y - y) * box.height < 6;
            add(tap ? placeAt(end.x, end.y) : coverSpanning(start.current, end));
            start.current = undefined;
            setDraft(undefined);
          }}
          onPointerCancel={() => {
            start.current = undefined;
            setDraft(undefined);
          }}
        >
          <img
            src={picture.url}
            alt={t("view.alt", { number })}
            draggable={false}
            className="block max-h-[max(180px,calc(var(--visible,100dvh)-290px))] max-w-full [@media(max-height:519px)]:max-h-[max(140px,calc(var(--visible,100dvh)-200px))]"
          />
          {covers.map((cover, index) => (
            <div
              key={index}
              data-cover=""
              // An element that is moved with the keyboard; screen readers pass its keys on.
              role="application"
              aria-roledescription={t("cover.name", { number: index + 1 })}
              aria-label={`${t("cover.name", { number: index + 1 })}: ${position(cover)}`}
              aria-describedby="cover-help"
              tabIndex={0}
              onKeyDown={(event) => onKey(event, index)}
              className="absolute forced-color-adjust-none outline-none focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-ring"
              style={look(cover)}
            />
          ))}
          {draft && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute opacity-85 forced-color-adjust-none"
              style={look(draft)}
            />
          )}
        </div>
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
      <div className="flex flex-wrap items-center gap-2 px-5 pt-3 pb-[max(14px,env(safe-area-inset-bottom))] sm:px-7 sm:pb-5">
        <Button variant="ghost" focusableWhenDisabled disabled={!covers.length} onClick={undo}>
          <Undo2 aria-hidden="true" />
          {t("cover.undo")}
        </Button>
        <Button
          variant="outline"
          className="flex-1 sm:ml-auto sm:flex-none"
          onClick={() => {
            focusLast.current = true;
            add(placeAt(0.5, between(0.1, 0.2 + covers.length * 0.1, 0.9)));
          }}
        >
          <Plus aria-hidden="true" />
          {t("cover.add")}
        </Button>
        <Button
          className="max-sm:w-full"
          focusableWhenDisabled
          disabled={saving}
          onClick={() => {
            setSaving(true);
            void onDone(covers).finally(() => setSaving(false));
          }}
        >
          <Check aria-hidden="true" />
          {t("cover.done")}
        </Button>
      </div>
    </div>
  );
}
