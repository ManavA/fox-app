import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import { setupKeyAction, type SetupStep } from "../../../onboarding/setupSteps.logic";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { SidebarInset } from "../../ui/sidebar";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";

export interface SetupAction {
  readonly label: ReactNode;
  readonly onClick: () => void;
  readonly disabled?: boolean;
}

function useSetupStepNames(): Record<SetupStep, string> {
  const gt = useGT();
  return {
    welcome: gt`Welcome`,
    look: gt({ context: "setup step, how the app looks" })`Look`,
    agents: gt`Agents`,
    computer: gt`Your Mac`,
    work: gt`Your work`,
    phone: gt`Phone`,
    ready: gt({ context: "last setup step" })`Ready`,
  };
}

function StepHeading({
  title,
  sentence,
  wide,
}: {
  readonly title: string;
  readonly sentence: string;
  readonly wide: boolean;
}) {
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
        className={cn(
          "font-semibold tracking-tight text-balance text-foreground outline-none",
          wide ? "text-4xl" : "text-2xl",
        )}
      >
        {title}
      </h1>
      <p className={cn("text-pretty text-muted-foreground", wide ? "text-lg" : "text-sm")}>
        {sentence}
      </p>
    </div>
  );
}

/**
 * One step of setup: a drawing, a title, a sentence, the step itself, and Back, Skip and the main
 * action, always in the same place. It fills the main pane of the app and blocks nothing around it.
 */
export function SetupFrame({
  steps,
  step,
  onStep,
  busy,
  title,
  sentence,
  drawing,
  wide = false,
  back,
  skip,
  main,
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
  /** One centered column, for a step with nothing to fill in. */
  readonly wide?: boolean;
  readonly back: SetupAction | null;
  readonly skip: SetupAction | null;
  readonly main: SetupAction;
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
                            "h-1.5 rounded-full transition-[width,background-color] duration-300 motion-reduce:transition-none",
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
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-both",
            !wide && "@3xl:flex-row @3xl:overflow-hidden",
          )}
        >
          <div
            key={step}
            className={cn(
              "flex shrink-0 flex-col justify-center px-6",
              wide
                ? "m-auto w-full max-w-xl py-6"
                : "pt-4 @3xl:w-[40%] @3xl:max-w-lg @3xl:overflow-y-auto @3xl:px-10 @3xl:py-8",
            )}
          >
            <div
              className={cn(
                "flex flex-col gap-6 transition-[opacity,translate] duration-300 ease-drawer starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none",
                wide && "items-center text-center",
              )}
            >
              <div aria-hidden className={wide ? undefined : "@max-3xl:hidden"}>
                {drawing}
              </div>
              <StepHeading title={title} sentence={sentence} wide={wide} />
            </div>
          </div>
          <div
            className={cn(
              "flex min-w-0 flex-col scrollbar-gutter-both px-6 py-6",
              !wide && "flex-1 @3xl:overflow-y-auto @3xl:pr-10 @3xl:pl-2",
            )}
          >
            <div className={cn("m-auto w-full max-w-2xl", !wide && "@max-3xl:mt-0")}>
              {children}
            </div>
          </div>
        </div>
        <footer className="flex min-h-16 shrink-0 flex-wrap items-center gap-3 border-t border-border/60 px-6 py-3">
          {back === null ? null : (
            <Button variant="ghost-muted" disabled={busy || back.disabled} onClick={back.onClick}>
              {back.label}
            </Button>
          )}
          <span className="flex-1" />
          {skip === null ? null : (
            <Button variant="ghost-muted" disabled={busy || skip.disabled} onClick={skip.onClick}>
              {skip.label}
            </Button>
          )}
          <Button disabled={busy || main.disabled} onClick={main.onClick}>
            {main.label}
          </Button>
        </footer>
      </div>
    </SidebarInset>
  );
}

export const continueLabel = <T context="verb, goes to the next setup step">Continue</T>;
