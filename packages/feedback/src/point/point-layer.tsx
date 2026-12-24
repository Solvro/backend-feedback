import { X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormController } from "../form/controller.ts";
import { Button } from "../form/ui/button.tsx";
import { t } from "../i18n.ts";
import { describeTarget } from "../picture/capture.ts";
import { elementAt, scrollerAt, targets, wider } from "./targets.ts";

/**
 * Choose an element with a mouse, a finger or the keyboard. A clear layer over the page takes
 * every press, so nothing on the page reacts and open menus stay open.
 */
export default function PointLayer({ controller }: { controller: FormController }) {
  const { host, options } = controller.shell;
  const [target, setTarget] = useState<Element>();
  const [box, setBox] = useState<DOMRect>();
  const [touch, setTouch] = useState(() => matchMedia("(pointer: coarse)").matches);
  const layer = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [low, setLow] = useState(false);
  const current = useRef<Element>(undefined);
  const drag = useRef<{ y: number; scroller: Element }>(undefined);
  const smaller = useRef<Element[]>([]);
  /** What pressed last. In Safari a click does not say that it was a finger. */
  const pressed = useRef("mouse");

  const choose = useCallback((element: Element | undefined) => {
    current.current = element;
    setTarget(element);
    setBox(element?.getBoundingClientRect());
  }, []);
  const point = (element: Element | undefined) => {
    smaller.current = [];
    choose(element);
  };
  const widen = () => {
    const next = target && wider(target);
    if (!next) return;
    smaller.current.push(target);
    choose(next);
  };

  // Focus arrives on the layer itself, so that keys work at once and the help is read out.
  useEffect(() => layer.current?.focus({ preventScroll: true }), []);

  // The outline follows the element while the page scrolls or moves.
  useLayoutEffect(() => {
    let frame = 0;
    const follow = () => {
      const next = current.current?.getBoundingClientRect();
      setBox((old) =>
        old &&
        next &&
        old.x === next.x &&
        old.y === next.y &&
        old.width === next.width &&
        old.height === next.height
          ? old
          : next,
      );
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, []);

  function step(by: number) {
    const all = targets(host);
    if (!all.length) return;
    let index = target ? all.indexOf(target) : -1;
    if (index < 0) {
      // Begin with what is on the screen now.
      const first = all.findIndex((element) => element.getBoundingClientRect().top >= 0);
      index = by > 0 ? Math.max(0, first) : Math.max(0, first - 1);
    } else index = (index + by + all.length) % all.length;
    const next = all[index]!;
    next.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Keep it clear of the bar at the top.
    const top = next.getBoundingClientRect().top;
    if (top < 150) scrollerAt(innerWidth / 2, innerHeight / 2, -1, host).scrollBy(0, top - 160);
    point(next);
  }

  function onKeyDown(event: KeyboardEvent) {
    const inside = event.composedPath();
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      controller.stopPointing();
      return;
    }
    // Buttons in the bar keep their own keys.
    if (bar.current && inside.includes(bar.current)) return;
    const keys: Record<string, () => void> = {
      Tab: () => step(event.shiftKey ? -1 : 1),
      ArrowRight: () => step(1),
      ArrowDown: () => step(1),
      ArrowLeft: () => step(-1),
      ArrowUp: () => step(-1),
      "+": widen,
      "-": () => {
        const back = smaller.current.pop();
        if (back) choose(back);
      },
      Enter: () => target && controller.stopPointing(target),
      " ": () => target && controller.stopPointing(target),
    };
    const act = keys[event.key];
    if (!act) return;
    event.preventDefault();
    if (layer.current && !inside.includes(layer.current)) layer.current.focus();
    act();
  }
  // On the window: after a press on the page's edge, focus may be anywhere.
  const keyed = useRef(onKeyDown);
  keyed.current = onKeyDown;
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keyed.current(event);
    addEventListener("keydown", listen, true);
    return () => removeEventListener("keydown", listen, true);
  }, []);

  // Wheel and finger scroll what is under them, also a scrolling part of the page.
  useEffect(() => {
    const element = layer.current!;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      scrollerAt(event.clientX, event.clientY, event.deltaY, host).scrollBy(
        event.deltaX,
        event.deltaY,
      );
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [host]);

  // Exactly the words that will be sent, with the same covers as in the picture.
  const [words, setWords] = useState("");
  useEffect(() => {
    const stop = new AbortController();
    if (target)
      describeTarget(target, { host, person: options.person, signal: stop.signal }).then(
        ({ what }) => !stop.signal.aborted && setWords(what),
        () => {},
      );
    return () => stop.abort();
  }, [target, host, options.person]);
  const help = t(touch ? "point.touch" : "point.mouse");

  // The bar moves to the bottom when it would hide more of the element at the top.
  useLayoutEffect(() => {
    if (!box || !bar.current) return;
    const height = bar.current.offsetHeight + 24;
    const above = Math.min(box.bottom, height) - box.top;
    const below = box.bottom - Math.max(box.top, innerHeight - height);
    setLow(above > 0 && above > below);
  }, [box]);

  return (
    <div
      ref={layer}
      role="application"
      aria-label={`${t("point.title")}. ${t("point.keys")}`}
      tabIndex={0}
      data-point-layer=""
      className="fixed inset-0 z-2147483001 cursor-crosshair touch-none outline-none select-none"
      onPointerMove={(event) => {
        if (event.pointerType === "touch") {
          if (!drag.current) return;
          const dy = drag.current.y - event.clientY;
          drag.current = { ...drag.current, y: event.clientY };
          drag.current.scroller.scrollBy(0, dy);
          return;
        }
        if (event.target !== event.currentTarget) return;
        setTouch(false);
        const under = elementAt(event.clientX, event.clientY, host);
        if (under !== current.current) point(under);
      }}
      onPointerDown={(event) => {
        pressed.current = event.pointerType;
        if (event.pointerType !== "touch" || event.target !== event.currentTarget) return;
        setTouch(true);
        drag.current = {
          y: event.clientY,
          scroller: scrollerAt(event.clientX, event.clientY, 1, host),
        };
      }}
      onPointerUp={() => (drag.current = undefined)}
      onPointerCancel={() => (drag.current = undefined)}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const under = elementAt(event.clientX, event.clientY, host);
        // A finger hides what it presses, so the choice is shown first and then confirmed.
        if (pressed.current === "touch") point(under);
        else if (under) controller.stopPointing(under);
      }}
    >
      {box && (
        <div
          aria-hidden="true"
          data-point-outline=""
          className="pointer-events-none absolute rounded-[6px] border-[3px] border-[#d6246e] shadow-[0_0_0_2px_#fff,0_0_0_200vmax_rgb(8_16_42/0.35)]"
          style={{
            left: box.left - 5,
            top: box.top - 5,
            width: box.width + 10,
            height: box.height + 10,
          }}
        />
      )}
      <div
        ref={bar}
        className={`absolute inset-x-3 mx-auto flex max-w-[560px] cursor-default flex-col gap-2 rounded-[16px] border border-border bg-background p-3 pl-4 text-foreground drop-shadow-sheet ${low ? "bottom-[max(12px,env(safe-area-inset-bottom))]" : "top-[max(12px,env(safe-area-inset-top))]"}`}
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 py-0.5">
            <p className="text-[17px] leading-6 font-bold">{t("point.title")}</p>
            <p className="text-[15px] leading-[22px] text-muted-foreground">
              {help} <span className="max-sm:sr-only">{t("point.keys")}</span>
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("point.cancel")}
            onClick={() => controller.stopPointing()}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        <p
          role="status"
          className="text-[15px] leading-[22px] line-clamp-2 font-semibold wrap-anywhere empty:hidden"
        >
          {words ?? ""}
        </p>
        {target && touch && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={widen} className="flex-1">
              {t("point.wider")}
            </Button>
            <Button className="flex-1" onClick={() => controller.stopPointing(target)}>
              {t("point.use")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
