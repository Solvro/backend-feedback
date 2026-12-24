import { X } from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { tn } from "../counted.ts";
import { t } from "../i18n.ts";
import { outcomeOf } from "../outcome.ts";
import { describeProblem } from "../messages.ts";
import { Composer } from "./composer.tsx";
import type { FormController, State } from "./controller.ts";
import { useNamedGuards, useOnline, useVisibleArea } from "./hooks.ts";
import { KindPicker } from "./kind-picker.tsx";
import { PictureList } from "./picture-list.tsx";
import { PreviewNotice } from "./preview-notice.tsx";
import { Privacy } from "./privacy.tsx";
import { ProblemNote } from "./problem-note.tsx";
import { SentView } from "./sent-view.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog.tsx";
import { Working } from "./working.tsx";

const PictureView = lazy(() => import("../picture/picture-view.tsx"));
const PointLayer = lazy(() => import("../point/point-layer.tsx"));

export function FeedbackForm({ controller }: { controller: FormController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { root } = controller.shell;
  const { short } = useVisibleArea(root);
  useNamedGuards(root);
  const { view } = state;

  function onKeyDown(event: KeyboardEvent) {
    // Our events never reach the page, so closing by Escape is handled here and not by Base UI.
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (state.view === "picture") controller.closePicture();
    else controller.close();
  }

  return (
    <>
      <Dialog open={view === "form" || view === "picture" || view === "sent"} modal="trap-focus">
        <DialogContent
          container={root}
          wide={view === "picture"}
          initialFocus={false}
          finalFocus={false}
          onKeyDown={onKeyDown}
          onBackdrop={() => view === "form" && controller.close()}
        >
          {view === "form" && <ReportForm state={state} controller={controller} short={short} />}
          {view === "picture" && (
            <Suspense fallback={<Loading />}>
              <PictureView state={state} controller={controller} />
            </Suspense>
          )}
          {view === "sent" && state.sent && <SentView {...state.sent} controller={controller} />}
        </DialogContent>
      </Dialog>
      {view === "pointing" && (
        <Suspense fallback={null}>
          <PointLayer controller={controller} />
        </Suspense>
      )}
      <div role="status" className="sr-only">
        <span key={state.announcement.turn}>{state.announcement.text}</span>
      </div>
    </>
  );
}

const Loading = () => (
  <div className="flex min-h-60 items-center justify-center gap-3" role="status">
    <Working />
    {t("view.loading")}
  </div>
);

function ReportForm({
  state,
  controller,
  short,
}: {
  state: State;
  controller: FormController;
  short: boolean;
}) {
  const online = useOnline();
  const trap = useRef<HTMLInputElement>(null);
  const { problem, sending, config, closedReason, draft, lost } = state;
  const locked = sending !== "no";
  // After "offline" the button waits for the connection; the person presses it, not we.
  const waiting = problem?.code === "offline" && !online;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!waiting) void controller.send(trap.current?.value);
  }

  const problemText = () => {
    if (!problem) return "";
    if (problem.code === "unseen") return t("picture.unseen");
    return describeProblem(problem);
  };
  const kept = problem?.place === "send" && draft === "saved";

  const outcome = outcomeOf(state);
  const notice = (
    <p className="text-sm leading-5 text-muted-foreground">
      {t(
        outcome === "direct"
          ? "send.notice.direct"
          : outcome === "unknown"
            ? "send.notice.unknown"
            : "send.notice",
      )}
    </p>
  );

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogHeader>
        <DialogTitle>{t("form.title")}</DialogTitle>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("form.close")}
          onClick={() => controller.close()}
        >
          <X aria-hidden="true" />
        </Button>
      </DialogHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 pt-2 pb-4 sm:px-7">
        {closedReason && !problem && (
          <p
            role="status"
            className="border-l-4 border-destructive bg-muted py-2.5 pr-3 pl-3 text-[15px] leading-[22px]"
          >
            {describeProblem(closedReason)}
          </p>
        )}
        <PreviewNotice state={state} />
        <div>
          <KindPicker
            value={state.kind}
            kinds={config.kinds}
            disabled={locked}
            onChange={(kind) => controller.setKind(kind)}
          />
          {problem?.place === "kind" && (
            <ProblemNote turn={problem.turn} className="mt-2">
              {problemText()}
            </ProblemNote>
          )}
        </div>
        <Composer state={state} controller={controller} problemText={problemText} />
        {draft === "failed" && (
          <p role="status" className="-mt-2 text-sm leading-5 font-semibold text-destructive">
            {t("error.draft_not_saved")}
          </p>
        )}
        {problem?.place === "add" && <ProblemNote turn={problem.turn}>{problemText()}</ProblemNote>}
        {lost > 0 && <LostPictures count={lost} onDismiss={() => controller.forgetLost()} />}
        <PictureList state={state} controller={controller} problemText={problemText} />
        <Privacy state={state} controller={controller} />
        {/* People never see this field; programs that fill in everything do. */}
        <div aria-hidden="true" className="absolute -left-[9999px] size-px overflow-hidden">
          <input ref={trap} type="text" name="website" tabIndex={-1} autoComplete="off" />
        </div>
        {short && notice}
      </div>

      <div className="flex flex-col gap-3 border-t border-border px-5 pt-3 pb-[max(14px,env(safe-area-inset-bottom))] sm:px-7 sm:pb-5">
        {problem?.place === "send" && (
          <ProblemNote turn={problem.turn}>
            {problemText()}
            {kept && <> {t(state.pictures.length ? "error.kept.noPictures" : "error.kept")}</>}
          </ProblemNote>
        )}
        <p role="status" className="text-[15px] leading-[22px] empty:hidden">
          {sending === "slow" ? t("send.slow") : state.stopped ? t("send.stopped") : ""}
        </p>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
          {!short && <div className="flex-1">{notice}</div>}
          {short && <div className="flex-1 max-sm:hidden" />}
          <SendButtons
            sending={locked}
            stopped={state.stopped}
            waiting={waiting}
            controller={controller}
          />
        </div>
      </div>
    </form>
  );
}

function SendButtons({
  sending,
  stopped,
  waiting,
  controller,
}: {
  sending: boolean;
  stopped: boolean;
  waiting: boolean;
  controller: FormController;
}) {
  const send = useRef<HTMLButtonElement>(null);
  // The pressed "Stop" button is gone, so focus goes to what comes next.
  useEffect(() => {
    if (stopped) send.current?.focus({ preventScroll: true });
  }, [stopped]);
  return (
    <div className="flex shrink-0 gap-2">
      {sending && (
        <Button variant="outline" onClick={() => controller.stopSending()}>
          {t("send.stop")}
        </Button>
      )}
      <Button
        ref={send}
        type="submit"
        // Stays focusable, so that the reason can be read.
        focusableWhenDisabled
        disabled={sending || waiting}
        className="flex-1 sm:min-w-36"
      >
        {sending && <Working />}
        {t(sending ? "send.sending" : "send.button")}
      </Button>
    </div>
  );
}

function LostPictures({ count, onDismiss }: { count: number; onDismiss(): void }) {
  return (
    <div className="flex items-center gap-2 rounded-field border border-border pl-3.5 text-[15px] leading-[22px]">
      <p role="status" className="flex-1 py-2.5">
        {tn("picture.lost", count)}
      </p>
      <Button variant="ghost" size="icon" aria-label={t("form.close")} onClick={onDismiss}>
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
