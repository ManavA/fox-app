import { T, useGT } from "gt-react";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import { setupKeyAction, type SetupStep } from "../../../onboarding/setupSteps.logic";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { SidebarInset } from "../../ui/sidebar";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";

const FADE = "transition-opacity starting:opacity-0 motion-reduce:transition-none";
const STEP_FADE = "*:transition-opacity *:starting:opacity-0 motion-reduce:*:transition-none";

/** One narrow column, wider where a step has tiles or a list. */
const COLUMN = {
  tiles: "max-w-xl",
  list: "max-w-3xl",
} as const;

export interface SetupAction {
  readonly label: ReactNode;
  readonly onClick: () => void;
  readonly disabled?: boolean;
}

function useSetupStepNames(): Record<SetupStep, string> {
  const gt = useGT();
  return {
    look: gt({ context: "setup step, how the app looks" })`Look`,
    agents: gt`Agents and permissions`,
    try: gt`Sample project`,
    work: gt`Folder`,
  };
}

function StepHeading({ title, sentence }: { readonly title: string; readonly sentence: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the focus to a new step, so a screen reader reads it
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="space-y-2">
      <h1
        ref={ref}
        tabIndex={-1}
        className="text-3xl font-semibold tracking-tight text-balance text-foreground outline-none"
      >
        {title}
      </h1>
      <p className="text-pretty text-muted-foreground">{sentence}</p>
    </div>
  );
}

/**
 * One step of setup: a drawing, a title, a sentence, the step itself, and Back, the main action and
 * Skip, always in the same place. It fills the main pane of the app and blocks nothing around it.
 */
export function SetupFrame({
  steps,
  step,
  onStep,
  busy,
  title,
  sentence,
  drawing,
  width,
  back,
  skip,
  main,
  second,
  note,
  canClose,
  onClose,
  onEscape,
  children,
}: {
  readonly steps: ReadonlyArray<SetupStep>;
  readonly step: SetupStep;
  readonly onStep: (step: SetupStep) => void;
  /** Work that leaving the step would cut short. */
  readonly busy: boolean;
  readonly title: string;
  readonly sentence: string;
  readonly drawing: ReactNode;
  readonly width: keyof typeof COLUMN;
  readonly back: SetupAction | null;
  readonly skip: SetupAction | null;
  readonly main: SetupAction;
  /** Another way on, beside the main one. */
  readonly second?: SetupAction | undefined;
  /** What skipping this step means, or what it still needs. */
  readonly note?: string | null | undefined;
  /** Indexing goes on without the page, so it holds the steps but not the way out. */
  readonly canClose: boolean;
  /** Leaves setup, for a person who opened it again. */
  readonly onClose?: (() => void) | undefined;
  readonly onEscape: (() => void) | undefined;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const names = useSetupStepNames();
  const pageRef = useRef<HTMLDivElement>(null);
  const index = steps.indexOf(step);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || busy) return;
    const target = event.target instanceof Element ? event.target : null;
    const focused = target === document.body ? null : target;
    // Dialogs, menus and the sidebar keep their own keys.
    if (focused !== null && pageRef.current?.contains(focused) !== true) return;
    const run = {
      main: main.disabled ? undefined : main.onClick,
      skip: onEscape,
      next: steps[index + 1] && (() => onStep(steps[index + 1]!)),
      previous: steps[index - 1] && (() => onStep(steps[index - 1]!)),
    };
    const action = setupKeyAction(event, focused);
    if (action === null || run[action] === undefined) return;
    event.preventDefault();
    run[action]();
  });
  // On window so popups and the sign-in terminal, which handle Escape on document, go first.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for setup's keys anywhere on the page, including with nothing focused
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Welcome`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div
        ref={pageRef}
        className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-background"
        aria-busy={busy}
      >
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron || steps.length > 1 ? (
          <WorkspacePageHeader electron={isElectron}>
            <span className="flex-1" />
            {steps.length > 1 ? (
              <nav aria-label={gt`Setup progress`} className="flex items-center">
                {steps.map((id, at) => (
                  <SharedTooltipTrigger
                    key={id}
                    label={names[id]}
                    side="bottom"
                    render={
                      <button
                        type="button"
                        disabled={busy}
                        aria-current={id === step ? "step" : undefined}
                        aria-label={gt`${{ step: names[id] }}, step ${{ number: at + 1 }} of ${{ total: steps.length }}`}
                        onClick={() => onStep(id)}
                        className="group flex h-8 cursor-pointer items-center rounded-md px-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
                      >
                        <span
                          className={cn(
                            "h-1.5 rounded-full transition-[width,background-color] motion-move motion-reduce:transition-none",
                            at === index
                              ? "w-7 bg-primary"
                              : at < index
                                ? "w-3 bg-primary/45 group-hover:bg-primary/70"
                                : "w-3 bg-foreground/15 group-hover:bg-foreground/30",
                          )}
                        />
                      </button>
                    }
                  />
                ))}
              </nav>
            ) : null}
            <span className="flex flex-1 justify-end">
              {onClose === undefined ? null : (
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt`Close setup`}
                  disabled={!canClose}
                  onClick={onClose}
                >
                  <XIcon />
                </Button>
              )}
            </span>
          </WorkspacePageHeader>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-both">
          <div
            className={cn(
              "m-auto flex w-full flex-col items-center gap-5 px-6 py-4",
              COLUMN[width],
            )}
          >
            <div key={step} className={cn("flex flex-col items-center gap-5 text-center", FADE)}>
              {drawing === null ? null : <div aria-hidden>{drawing}</div>}
              <StepHeading title={title} sentence={sentence} />
            </div>
            {/* Not remounted: installs and sign-ins on the agents step go on behind the others. */}
            <div className={cn("w-full", STEP_FADE)}>{children}</div>
          </div>
        </div>
        <footer className="flex min-h-28 shrink-0 flex-col items-center gap-1 px-6 pt-3">
          <div className="flex flex-wrap items-center justify-center gap-3">
            {back === null ? null : (
              <Button
                variant="outline"
                size="icon-lg-pill"
                disabled={busy || back.disabled}
                onClick={back.onClick}
              >
                <ArrowLeftIcon aria-hidden />
                <span className="sr-only">{back.label}</span>
              </Button>
            )}
            <Button
              size="lg-pill"
              className="min-w-52"
              disabled={busy || main.disabled}
              onClick={main.onClick}
            >
              {main.label}
            </Button>
            {second === undefined ? null : (
              <Button
                variant="outline"
                size="lg-pill"
                disabled={busy || second.disabled}
                onClick={second.onClick}
              >
                {second.label}
              </Button>
            )}
          </div>
          {skip === null ? null : (
            <Button
              variant="ghost-muted"
              size="sm"
              disabled={busy || skip.disabled}
              onClick={skip.onClick}
            >
              {skip.label}
            </Button>
          )}
          {note ? <p className="pb-2 text-center text-xs text-muted-foreground">{note}</p> : null}
        </footer>
      </div>
    </SidebarInset>
  );
}

export const continueLabel = <T context="verb, goes to the next setup step">Continue</T>;
