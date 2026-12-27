import type {
  ComputerControlStatus,
  ComputerPermissionHelp,
  ComputerPermissionId,
  DesktopComputerSetup,
  DesktopComputerSetupAction,
} from "@t3tools/contracts/computerControl";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { Button, InlineButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
  computerPermissionCopy,
  usesOverridePage,
  WITHOUT_PERMISSION,
} from "./computerPermissionCopy";
import {
  type ComputerSetupState,
  type ComputerSetupStep,
  type ComputerSetupTrouble,
  computerSetupSteps,
  computerSetupTroubles,
  isComputerSetupStepDone,
  isPermissionStep,
  mustMoveFox,
  nextComputerSetupStep,
} from "./computerSetup.logic";
import { MacPermissionDrawing } from "./MacPermissionDrawing";

/** Long enough to see that the step turned green. */
const NEXT_STEP_MS = 1_200;
/** By then a person who found the switch has pressed it. */
const TROUBLE_MS = 12_000;

const EXAMPLE_PROMPT = msg("Open the calculator, work out 18% of 240 and tell me the result.");

/** Every call resolves to what went wrong, or null. */
export interface ComputerSetupActions {
  readonly approve: () => Promise<unknown>;
  readonly help: (
    permission: ComputerPermissionId,
    help: ComputerPermissionHelp,
  ) => Promise<unknown>;
  /** Resolves to whether it worked. */
  readonly run: (action: DesktopComputerSetupAction) => Promise<boolean>;
  /** Shows a notification and, once the system did, turns them on in Fox. */
  readonly tryNotifications: () => Promise<boolean>;
  readonly turnOnNotifications: () => Promise<void>;
  /** The title that Fox read from its own test window. */
  readonly test: () => Promise<string | null>;
}

export interface ComputerSetupProps {
  readonly status: ComputerControlStatus;
  /** Null until the desktop app has answered. */
  readonly computer: DesktopComputerSetup | null;
  readonly dictation: boolean;
  /** Chats on this computer that a restart of Fox ends. */
  readonly runningChats: number;
  readonly startAt?: ComputerSetupStep | undefined;
  /** Fox has started again since the person was asked for `startAt`. */
  readonly restarted?: boolean;
  readonly actions: ComputerSetupActions;
  /** The open step, so that the setup goes on after a restart, or null at the end. */
  readonly onStep: (step: ComputerSetupStep | null, asked: boolean) => void;
  readonly onTryPrompt: (prompt: string) => void;
  readonly onClose: () => void;
  readonly troubleAfterMs?: number;
}

export function ComputerSetup(props: ComputerSetupProps) {
  const { status, computer, dictation, startAt, restarted = false, onStep } = props;
  const gt = useGT();
  const [notified, setNotified] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const state: ComputerSetupState = {
    status,
    computer,
    dictation,
    notified,
    tested: title !== null,
  };
  const steps = computerSetupSteps(state);
  const [step, setStep] = useState<ComputerSetupStep | null>(() =>
    startAt !== undefined && steps.includes(startAt) ? startAt : nextComputerSetupStep(state),
  );
  const [askedStep, setAskedStep] = useState<ComputerSetupStep | null>(
    restarted ? (startAt ?? null) : null,
  );
  const asked = step !== null && askedStep === step;
  const [stayHere, setStayHere] = useState(false);
  const isMac = status.platform === "darwin";
  const mustMove = isMac && !stayHere && mustMoveFox(computer);

  const reportStep = useStableCallback(onStep);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- macOS quits Fox after some answers, so the open step stays in storage until the setup is done or left
  useEffect(() => {
    reportStep(step, asked);
    return () => reportStep(null, false);
  }, [step, asked, reportStep]);

  const goOn = useStableCallback(() => {
    if (step !== null) setStep(nextComputerSetupStep(state, step));
  });
  // The test shows what Fox read, so the person decides when to go on.
  const isDone = step !== null && isComputerSetupStepDone(step, state);
  const goesOnByItself = isDone && step !== "test" && !mustMove;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer: a finished step stays green for a moment before the next one opens
  useEffect(() => {
    if (!goesOnByItself) return;
    const timer = window.setTimeout(goOn, NEXT_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [goesOnByItself, goOn]);

  const heading = isMac ? gt`Let Fox use your Mac` : gt`Let Fox use this computer`;
  if (mustMove && computer) {
    return (
      <SetupPage heading={heading}>
        <MoveFox
          computer={computer}
          runningChats={props.runningChats}
          onLookAgain={() => props.actions.run("look-again")}
          onMove={() => props.actions.run("move-to-applications")}
          onStay={() => setStayHere(true)}
        />
      </SetupPage>
    );
  }
  if (step === null) {
    return (
      <SetupPage heading={heading}>
        <SetupEnd
          missing={steps.filter(
            (candidate) => candidate !== "test" && !isComputerSetupStepDone(candidate, state),
          )}
          status={status}
          onOpen={setStep}
          onTryPrompt={props.onTryPrompt}
          onClose={props.onClose}
        />
      </SetupPage>
    );
  }
  return (
    <SetupPage
      heading={heading}
      progress={
        <SetupProgress
          steps={steps}
          current={step}
          isDone={(id) => isComputerSetupStepDone(id, state)}
        />
      }
    >
      <StepView
        key={step}
        {...props}
        step={step}
        isDone={isDone}
        restarted={restarted && step === startAt}
        title={title}
        onTitle={setTitle}
        onNotified={() => setNotified(true)}
        onAsked={() => setAskedStep(step)}
        onSkip={goOn}
      />
    </SetupPage>
  );
}

function SetupPage({
  heading,
  progress,
  children,
}: {
  readonly heading: string;
  readonly progress?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6 px-6 pt-10 pb-10 sm:pt-16">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-sm text-muted-foreground">{heading}</h1>
        {progress}
      </div>
      {children}
    </div>
  );
}

function SetupProgress({
  steps,
  current,
  isDone,
}: {
  readonly steps: ReadonlyArray<ComputerSetupStep>;
  readonly current: ComputerSetupStep;
  readonly isDone: (step: ComputerSetupStep) => boolean;
}) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>{gt`Step ${{ step: steps.indexOf(current) + 1 }} of ${{ total: steps.length }}`}</span>
      <span aria-hidden className="flex gap-1.5">
        {steps.map((step) => (
          <span
            key={step}
            className={cn(
              "size-2 rounded-full",
              isDone(step)
                ? "bg-success"
                : step === current
                  ? "bg-foreground"
                  : "bg-muted-foreground/30",
            )}
          />
        ))}
      </span>
    </div>
  );
}

function StepText({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
      <div className="space-y-2 text-muted-foreground">{children}</div>
    </div>
  );
}

/** Finds what the person changed in Finder: when this opens and whenever they come back. */
function useLookAgain(lookAgain: () => Promise<boolean>) {
  const look = useStableCallback(() => void lookAgain());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener: the person comes back from Finder, and macOS does not report moved apps
  useEffect(() => {
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [look]);
}

/** A button that restarts Fox. It asks first while chats run. */
function RestartButton({
  runningChats,
  onRestart,
  children,
  ...button
}: Pick<ComponentProps<typeof Button>, "size" | "variant" | "disabled"> & {
  readonly runningChats: number;
  readonly onRestart: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [asking, setAsking] = useState(false);
  if (!asking || runningChats === 0) {
    return (
      <Button {...button} onClick={() => (runningChats > 0 ? setAsking(true) : onRestart())}>
        {children}
      </Button>
    );
  }
  return (
    <div role="alert" className="w-full space-y-3 rounded-xl border p-4 text-sm">
      <p>
        {gt`${plural(
          { count: runningChats },
          {
            one: part`${{ count: runningChats }} chat is running. The restart stops it.`,
            other: part`${{ count: runningChats }} chats are running. The restart stops them.`,
          },
        )}`}
      </p>
      <div className="flex flex-wrap gap-3">
        <Button
          size="sm"
          variant="destructive"
          onClick={() => {
            setAsking(false);
            onRestart();
          }}
        >
          {gt`${plural(
            { count: runningChats },
            { one: part`Stop it and restart`, other: part`Stop them and restart` },
          )}`}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setAsking(false)}>
          <T>Cancel</T>
        </Button>
      </div>
    </div>
  );
}

function MoveFox({
  computer: { location, replaces },
  runningChats,
  onLookAgain,
  onMove,
  onStay,
}: {
  readonly computer: DesktopComputerSetup;
  readonly runningChats: number;
  readonly onLookAgain: () => Promise<boolean>;
  readonly onMove: () => Promise<boolean>;
  readonly onStay: () => void;
}) {
  const gt = useGT();
  const [state, setState] = useState<"idle" | "moving" | "failed">("idle");
  useLookAgain(onLookAgain);
  const version = replaces?.version ?? "";
  const canMove = replaces === null || replaces.kind === "replaceable";
  return (
    <>
      <StepText title={gt`Move Fox to Applications first`}>
        <p>
          {location === "disk-image"
            ? gt`Fox runs from the disk image it came in. macOS forgets what you allow there.`
            : location === "temporary"
              ? gt`macOS runs this Fox from a temporary place and forgets what you allow there.`
              : gt`Fox runs from Downloads. If you move or delete it later, you have to allow everything again.`}
        </p>
        <p>
          {replaces === null
            ? gt`Fox moves itself, starts again and comes back here.`
            : replaces.kind === "replaceable"
              ? gt`Fox moves itself, starts again and comes back here. Fox ${{ version }} in Applications goes to the Trash.`
              : replaces.kind === "newer"
                ? gt`Applications already has a newer Fox (${{ version }}). Quit this one and open that one.`
                : replaces.kind === "running"
                  ? gt`Fox ${{ version }} in Applications is open. Quit it, then come back here.`
                  : gt`Applications has another app with the same name, and Fox leaves it alone. Rename this Fox in Finder, then open it again.`}
        </p>
      </StepText>
      <div className="flex flex-wrap items-center gap-4">
        {canMove ? (
          <RestartButton
            runningChats={runningChats}
            disabled={state === "moving"}
            onRestart={() => {
              setState("moving");
              void onMove().then((moved) => setState(moved ? "moving" : "failed"));
            }}
          >
            {state === "moving" ? <Spinner /> : null}
            <T>Move to Applications</T>
          </RestartButton>
        ) : null}
        <InlineButton tone="muted" onClick={onStay}>
          <T>Go on without moving</T>
        </InlineButton>
      </div>
      {state === "failed" && canMove ? (
        <p role="alert" className="text-sm text-destructive">
          <T>
            Fox could not move itself, and nothing was replaced. Try again, or drag Fox to
            Applications in Finder and open it there.
          </T>
        </p>
      ) : null}
    </>
  );
}

function StepView(
  props: ComputerSetupProps & {
    readonly step: ComputerSetupStep;
    readonly isDone: boolean;
    readonly title: string | null;
    readonly onTitle: (title: string) => void;
    readonly onNotified: () => void;
    readonly onAsked: () => void;
    readonly onSkip: () => void;
  },
) {
  const { step } = props;
  if (step === "approve") return <ApproveStep {...props} />;
  if (step === "microphone") return <MicrophoneStep {...props} />;
  if (step === "notifications") return <NotificationStep {...props} />;
  if (step === "test") return <TestStep {...props} />;
  return isPermissionStep(step) ? <PermissionStep {...props} step={step} /> : null;
}

type StepProps = Parameters<typeof StepView>[0];

/** The live check, the one button and the way past it. */
function StepControls({
  isDone,
  waiting,
  button,
  without,
  onSkip,
}: {
  readonly isDone: boolean;
  /** What the person has to do now, once the button was pressed. */
  readonly waiting?: string | null;
  readonly button: ReactNode;
  readonly without: string;
  readonly onSkip: () => void;
}) {
  const gt = useGT();
  return (
    <>
      <div role="status" className="min-h-6 text-sm">
        {isDone ? (
          <span className="flex items-center gap-2 font-medium text-success-foreground">
            <CheckIcon className="size-5 rounded-full bg-success p-1 text-white" />
            {gt`Allowed`}
          </span>
        ) : waiting ? (
          <span className="flex items-start gap-2 text-muted-foreground">
            <Spinner size="sm" role="presentation" className="mt-0.5 shrink-0" />
            {waiting}
          </span>
        ) : null}
      </div>
      {isDone ? null : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-4">
            {button}
            <InlineButton tone="muted" onClick={onSkip}>
              <T>Skip</T>
            </InlineButton>
          </div>
          <p className="text-xs text-muted-foreground">{without}</p>
        </div>
      )}
    </>
  );
}

function StepFailure({ cause, fallback }: { readonly cause: unknown; readonly fallback: string }) {
  const messages = useMessages();
  if (cause === null) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {errorDisplayMessage(cause, messages) ?? fallback}
    </p>
  );
}

function ApproveStep({ status, isDone, actions, onSkip }: StepProps) {
  const gt = useGT();
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const isMac = status.platform === "darwin";
  return (
    <>
      <StepText
        title={isMac ? gt`Let agents control this Mac` : gt`Let agents control this computer`}
      >
        <p>
          <T>
            Agents in threads with Full access can then see the screen and use your apps. A window
            with a Stop button stays on the screen meanwhile.
          </T>
        </p>
      </StepText>
      <StepFailure cause={failure} fallback={gt`Could not ask.`} />
      <StepControls
        isDone={isDone}
        waiting={asking ? gt`Fox asks you once more in its own window. Answer there.` : null}
        button={
          <Button
            disabled={asking}
            onClick={() => {
              setAsking(true);
              void actions
                .approve()
                .then(setFailure)
                .finally(() => setAsking(false));
            }}
          >
            <T>Turn on</T>
          </Button>
        }
        without={gt`If you skip this, agents cannot see or use your apps.`}
        onSkip={onSkip}
      />
    </>
  );
}

function PermissionStep({
  step,
  status,
  computer,
  isDone,
  restarted = false,
  runningChats,
  actions,
  onAsked,
  onSkip,
  troubleAfterMs = TROUBLE_MS,
}: Omit<StepProps, "step"> & { readonly step: ComputerPermissionId }) {
  const gt = useGT();
  const messages = useMessages();
  const { platform, systemVersion, permissions } = status;
  const isMac = platform === "darwin";
  const copy = computerPermissionCopy(platform, step, systemVersion);
  const override = isMac && step === "accessibility" && usesOverridePage(systemVersion);
  const detail = permissions.find(({ id }) => id === step)?.detail;
  const [asked, setAsked] = useState(restarted);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [troubled, setTroubled] = useState(restarted);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer: the usual troubles appear by themselves when the switch does not come on
  useEffect(() => {
    if (!isMac || !asked || isDone || troubled) return;
    const timer = window.setTimeout(() => setTroubled(true), troubleAfterMs);
    return () => window.clearTimeout(timer);
  }, [isMac, asked, isDone, troubled, troubleAfterMs]);

  const help = (kind: ComputerPermissionHelp) => {
    setAsked(true);
    onAsked();
    setPending(true);
    void actions
      .help(step, kind)
      .then(setFailure)
      .finally(() => setPending(false));
  };
  return (
    <>
      <StepText title={messages(copy.title)}>
        <p>{messages(copy.purpose)}</p>
        <p>{messages(copy.instruction)}</p>
      </StepText>
      {isMac ? <MacPermissionDrawing page={messages(copy.title)} override={override} /> : null}
      <StepFailure cause={failure} fallback={gt`Could not ask for this permission.`} />
      {detail && !isDone ? <p className="text-sm text-muted-foreground">{detail}</p> : null}
      <StepControls
        isDone={isDone}
        waiting={
          !asked
            ? null
            : isMac
              ? gt`macOS asks only once. If you see no question, look for Fox in System Settings. This turns green by itself.`
              : gt`Waiting for your desktop. This turns green by itself.`
        }
        button={
          <Button
            disabled={pending && !isMac}
            onClick={() => help(asked && isMac ? "settings" : "ask")}
          >
            {asked && isMac ? gt`Open System Settings` : messages(copy.action)}
          </Button>
        }
        without={messages(WITHOUT_PERMISSION[step])}
        onSkip={onSkip}
      />
      {isDone || !isMac || !asked ? null : troubled ? (
        <Troubles
          troubles={computerSetupTroubles({ computer, restarted })}
          otherCopies={computer?.otherCopies ?? []}
          restarted={restarted}
          override={override}
          runningChats={runningChats}
          onLookAgain={() => actions.run("look-again")}
          onFinder={() => help("finder")}
          onRestart={() => help("restart")}
        />
      ) : (
        <InlineButton tone="muted" className="self-start" onClick={() => setTroubled(true)}>
          <T>It does not turn green</T>
        </InlineButton>
      )}
    </>
  );
}

function Troubles({
  troubles,
  otherCopies,
  restarted,
  override,
  runningChats,
  onLookAgain,
  onFinder,
  onRestart,
}: {
  readonly troubles: ReadonlyArray<ComputerSetupTrouble>;
  readonly otherCopies: ReadonlyArray<string>;
  readonly restarted: boolean;
  readonly override: boolean;
  readonly runningChats: number;
  readonly onLookAgain: () => Promise<boolean>;
  readonly onFinder: () => void;
  readonly onRestart: () => void;
}) {
  const gt = useGT();
  useLookAgain(onLookAgain);
  const finder = (
    <Button size="sm" variant="outline" onClick={onFinder}>
      <T>Show Fox in Finder</T>
    </Button>
  );
  const rows: Record<ComputerSetupTrouble, { title: string; text: string; button?: ReactNode }> = {
    managed: {
      title: gt`An organization manages this Mac`,
      text: gt`If the switch is gray, only your administrator can allow Fox. Ask them, or skip this step.`,
    },
    "old-copy": {
      title: gt`The list may have an older Fox`,
      text: restarted
        ? gt`Fox has started again and is still not allowed, so the switch belongs to an older copy. Select Fox in the list, press −, then add this Fox from Finder.`
        : gt`Its switch does not count for this one. Select Fox in the list, press −, then add this Fox from Finder.`,
      button: finder,
    },
    "not-listed": {
      title: gt`Fox is not in the list`,
      text: override
        ? gt`Press + below the list and choose Fox in Applications, or drag it there from Finder.`
        : gt`Drag Fox from Finder into the list, then switch it on.`,
      button: finder,
    },
    restart: {
      title: gt`Fox is switched on already`,
      text: gt`macOS may count it only after a restart. Fox comes back to this step.`,
      button: (
        <RestartButton
          size="sm"
          variant="outline"
          runningChats={runningChats}
          onRestart={onRestart}
        >
          <T>Restart Fox</T>
        </RestartButton>
      ),
    },
  };
  return (
    <section className="rounded-xl border" aria-label={gt`If it does not turn green`}>
      {troubles.map((trouble) => {
        const { title, text, button } = rows[trouble];
        return (
          <div
            key={trouble}
            className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 text-sm last:border-b-0"
          >
            <div className="min-w-0 flex-1 basis-64">
              <h3 className="font-medium">{title}</h3>
              <p className="text-muted-foreground">{text}</p>
              {trouble === "old-copy" && otherCopies.length > 0 ? (
                <p className="mt-1 text-xs break-all text-muted-foreground">
                  {gt`Also on this Mac: ${{ paths: otherCopies.join(", ") }}`}
                </p>
              ) : null}
            </div>
            {button}
          </div>
        );
      })}
    </section>
  );
}

function MicrophoneStep({ computer, runningChats, isDone, actions, onSkip }: StepProps) {
  const gt = useGT();
  const microphone = computer?.microphone ?? "unknown";
  const refused = microphone === "denied";
  const restricted = microphone === "restricted";
  return (
    <>
      <StepText title={gt`Microphone`}>
        <p>
          <T>You chose dictation, so Fox needs to hear you while you dictate.</T>
        </p>
        {refused ? (
          <p>
            <T>
              The answer was no once, and macOS does not ask again. Switch on Fox in the list. If
              nothing changes, restart Fox.
            </T>
          </p>
        ) : null}
        {restricted ? (
          <p>
            <T>An organization manages this Mac. Only your administrator can allow it.</T>
          </p>
        ) : null}
      </StepText>
      {refused ? <MacPermissionDrawing page={gt`Microphone`} override={false} /> : null}
      <StepControls
        isDone={isDone}
        button={
          restricted ? null : refused ? (
            <>
              <Button onClick={() => void actions.run("open-microphone-settings")}>
                <T>Open System Settings</T>
              </Button>
              <RestartButton
                variant="outline"
                runningChats={runningChats}
                onRestart={() => void actions.help("accessibility", "restart")}
              >
                <T>Restart Fox</T>
              </RestartButton>
            </>
          ) : (
            <Button onClick={() => void actions.run("ask-microphone")}>
              <T>Allow the microphone</T>
            </Button>
          )
        }
        without={gt`If you skip this, dictation does not work.`}
        onSkip={onSkip}
      />
    </>
  );
}

function NotificationStep({ status, isDone, actions, onNotified, onSkip }: StepProps) {
  const gt = useGT();
  const [state, setState] = useState<"idle" | "sending" | "refused">("idle");
  const isMac = status.platform === "darwin";
  const send = useStableCallback(() => {
    setState("sending");
    void actions.tryNotifications().then((shown) => {
      if (shown) onNotified();
      else setState("refused");
    });
  });
  const refused = state === "refused";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener: the person comes back from System Settings, and only a new notification shows whether it works
  useEffect(() => {
    if (!refused) return;
    window.addEventListener("focus", send);
    return () => window.removeEventListener("focus", send);
  }, [refused, send]);
  return (
    <>
      <StepText title={gt`Notifications`}>
        <p>
          <T>Fox tells you when an agent is done or needs you.</T>
        </p>
        {refused ? (
          <p role="alert">
            {isMac
              ? gt`macOS did not show it. Open System Settings, choose Fox and allow notifications. Fox tries again when you come back.`
              : gt`Your desktop did not show it. Allow notifications for Fox in its settings. Fox tries again when you come back.`}
          </p>
        ) : null}
      </StepText>
      <StepControls
        isDone={isDone}
        waiting={
          state === "sending" ? gt`Sending a notification. If the system asks, allow it.` : null
        }
        button={
          <>
            {refused && isMac ? (
              <Button onClick={() => void actions.run("open-notification-settings")}>
                <T>Open System Settings</T>
              </Button>
            ) : (
              <Button disabled={state === "sending"} onClick={send}>
                {refused ? gt`Try again` : gt`Send a test notification`}
              </Button>
            )}
            {refused ? (
              <Button
                variant="outline"
                onClick={() => void actions.turnOnNotifications().then(onNotified)}
              >
                <T>I saw it</T>
              </Button>
            ) : null}
          </>
        }
        without={gt`If you skip this, you have to look in Fox to see whether an agent is done.`}
        onSkip={onSkip}
      />
    </>
  );
}

function TestStep({ title, actions, onTitle, onSkip }: StepProps) {
  const gt = useGT();
  const [state, setState] = useState<"idle" | "running" | "failed">("idle");
  const closeWindow = useStableCallback(() => void actions.run("close-test-window"));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native test window with the step that opened it
  useEffect(() => closeWindow, [closeWindow]);
  return (
    <>
      <StepText title={gt`See it work`}>
        <p>
          <T>
            Fox opens a small window of its own and reads its title, the way agents read your
            windows. It clicks nothing and reads nothing else.
          </T>
        </p>
      </StepText>
      <div role="status" className="min-h-6 text-sm">
        {title === null ? null : (
          <span className="flex items-center gap-2 font-medium text-success-foreground">
            <CheckIcon className="size-5 rounded-full bg-success p-1 text-white" />
            {gt`Fox read “${{ title }}”. It works.`}
          </span>
        )}
        {state === "failed" ? (
          <span className="text-destructive">
            <T>Fox could not read its window. Try again, or restart Fox first.</T>
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        {title === null ? (
          <>
            <Button
              disabled={state === "running"}
              onClick={() => {
                setState("running");
                void actions.test().then((read) => {
                  setState(read === null ? "failed" : "idle");
                  if (read !== null) onTitle(read);
                });
              }}
            >
              {state === "running" ? <Spinner /> : null}
              {state === "failed" ? gt`Try again` : gt`Run the test`}
            </Button>
            <InlineButton tone="muted" onClick={onSkip}>
              <T>Skip</T>
            </InlineButton>
          </>
        ) : (
          <Button onClick={onSkip}>
            <T>Continue</T>
          </Button>
        )}
      </div>
    </>
  );
}

function SetupEnd({
  missing,
  status,
  onOpen,
  onTryPrompt,
  onClose,
}: {
  readonly missing: ReadonlyArray<ComputerSetupStep>;
  readonly status: ComputerControlStatus;
  readonly onOpen: (step: ComputerSetupStep) => void;
  readonly onTryPrompt: (prompt: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nameOf = (step: ComputerSetupStep) => {
    if (step === "approve") return gt`Computer control`;
    if (step === "microphone") return gt`Microphone`;
    if (step === "notifications") return gt`Notifications`;
    return isPermissionStep(step)
      ? messages(computerPermissionCopy(status.platform, step, status.systemVersion).title)
      : "";
  };
  const canControl = !missing.some((step) => step === "approve" || isPermissionStep(step));
  const prompt = messages(EXAMPLE_PROMPT);
  return (
    <>
      <StepText title={missing.length === 0 ? gt`All set` : gt`Done for now`}>
        <p>
          {canControl
            ? gt`Agents can use this computer in threads with Full access.`
            : gt`Agents can use your apps once the steps below are done. You find them again in Settings, Computer control.`}
        </p>
      </StepText>
      {missing.length === 0 ? null : (
        <ul className="rounded-xl border text-sm" aria-label={gt`Skipped`}>
          {missing.map((step) => {
            const name = nameOf(step);
            return (
              <li
                key={step}
                className="flex items-center justify-between gap-3 border-b px-4 py-2.5 last:border-b-0"
              >
                {name}
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={gt`Set up ${{ name }}`}
                  onClick={() => onOpen(step)}
                >
                  <T>Set up</T>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {canControl ? (
        <div className="space-y-3 rounded-xl border p-4">
          <h3 className="text-sm text-muted-foreground">
            <T>Something to try first</T>
          </h3>
          <p>{prompt}</p>
          <Button variant="outline" size="sm" onClick={() => onTryPrompt(prompt)}>
            <T>Open in a new chat</T>
          </Button>
          <p className="text-xs text-muted-foreground">
            <T>Choose Full access in that chat before you send it.</T>
          </p>
        </div>
      ) : null}
      <Button className="self-start" onClick={onClose}>
        <T>Done</T>
      </Button>
    </>
  );
}
