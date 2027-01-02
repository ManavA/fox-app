import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useBlocker } from "@tanstack/react-router";
import { T, useGT, plural, part } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { isWindowsPlatform } from "../../lib/utils";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useStableCallback } from "../../hooks/useStableCallback";
import { completeOnboarding } from "../../onboarding/firstRun";
import { SETUP_STEPS, type SetupStep } from "../../onboarding/setupSteps.logic";
import { useProjectScans } from "../../onboarding/useProjectScans";
import {
  setupStepKey,
  StoredSetupStep,
  StoredWelcomeImportSelection,
  type WelcomeImportSelection,
  welcomeImportSelectionKey,
} from "../../onboarding/welcomeState";
import { useSampleOffered } from "../../state/sample";
import { markTourOffered, useSample } from "../tour/tourStore";
import { useSampleTour } from "../tour/useSampleTour";
import { SampleFolder } from "./steps/SampleFolder";
import type { SampleProject } from "@t3tools/contracts/sampleProject";
import { useProjects } from "../../state/entities";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../../state/environments";
import { useImportSourcesLabel } from "../import/ImportCandidateList";
import { QuitActionSetting } from "../settings/QuitActionSetting";
import { toastManager } from "../ui/toast";
import { AgentsStep } from "./steps/AgentsStep";
import { NewProjectButton } from "../newProject/NewProjectButton";
import { FolderChooser, type ChosenFolder } from "./steps/FolderChooser";
import { PermissionChoice, usePermissionChoice } from "./steps/PermissionChoice";
import { useOpenFolder } from "./steps/useOpenFolder";
import { MacPermissionsTile, useOffersMacPermissions } from "./steps/MacPermissionsTile";
import { LookStep } from "./steps/LookStep";
import { AgentsDrawing } from "./steps/SetupDrawings";
import { continueLabel, SetupFrame, type SetupAction } from "./steps/SetupFrame";
import { TelemetryNotice } from "./steps/TelemetryNotice";
import { useGhosttyLook } from "./steps/useGhosttyLook";
import { useProjectImport } from "./steps/useProjectImport";
import { useWelcomeAgents } from "./steps/useWelcomeAgents";
import { WorkStep } from "./steps/WorkStep";

const WIDTH = {
  look: "tiles",
  agents: "list",
  try: "tiles",
  work: "tiles",
} as const satisfies Record<SetupStep, string>;

/**
 * Setup for one computer, one step at a time in the app's main pane. Every step is optional; only
 * a ready agent matters for chatting. A shortcut into one part of setup shows that step alone.
 */
export function WelcomePage({
  environmentId,
  onDone,
  onCancel,
  reviewProjects = false,
  setupInstanceId,
  connectAgent = false,
  startsChat = false,
}: {
  readonly environmentId: EnvironmentId;
  /** Opens the project, a chat in a folder of its own, or the way to copy a project. */
  readonly onDone: (
    target?:
      | ScopedProjectRef
      | "new-chat"
      | "without-folder"
      | "clone"
      | { readonly sample: SampleProject },
  ) => void | Promise<void>;
  // Leaves without importing or finishing setup, such as back to Settings.
  readonly onCancel?: (() => void) | undefined;
  readonly reviewProjects?: boolean;
  // An agent to start setting up on arrival, such as from a chat banner's Set up button.
  readonly setupInstanceId?: ProviderInstanceId | undefined;
  /** Shows the agents alone, for a person who has none yet. */
  readonly connectAgent?: boolean;
  /** Done opens a new chat once the first agent is ready, in place of the page before. */
  readonly startsChat?: boolean;
}) {
  const environments = useEnvironmentIdentities();
  const gt = useGT();
  const label =
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    gt`this computer`;
  const { readyCount, checking, firstClass, found, available, serverConfig } =
    useWelcomeAgents(environmentId);
  const offersOpenCode = [...found, ...available].some(({ driver }) => driver === "opencode");
  const agentReady = readyCount > 0;
  // Undefined until this computer has said which agents it has.
  const [hadAgent, setHadAgent] = useState<boolean>();
  if (hadAgent === undefined && (agentReady || !checking)) setHadAgent(agentReady);
  const { count: sourceCount } = useImportSourcesLabel(environmentId);
  // `fox-app` on PATH belongs to the primary computer, so only it offers that.
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  const offersPermissions = useOffersMacPermissions(environmentId, isPrimary);
  const onlyStep = reviewProjects
    ? "work"
    : setupInstanceId === undefined && !connectAgent
      ? null
      : "agents";
  const { chosen: permission } = usePermissionChoice(environmentId);
  const wasSampleTried = useSample() !== null;
  const ghostty = useGhosttyLook(onlyStep === null);
  const [storedStep, storeStep] = useLocalStorage(
    setupStepKey(environmentId),
    null,
    StoredSetupStep,
  );
  // As with the choices below, a failed write cannot hold setup on a step.
  const [savedStep, setSavedStep] = useState(storedStep);
  const sampleOffered = useSampleOffered(environmentId);
  const steps: ReadonlyArray<SetupStep> =
    onlyStep === null
      ? SETUP_STEPS.filter((candidate) => candidate !== "try" || sampleOffered)
      : [onlyStep];
  const step = onlyStep ?? (savedStep === "try" && !sampleOffered ? "work" : savedStep) ?? "look";
  const nextStep = steps[steps.indexOf(step) + 1];
  const previousStep = steps[steps.indexOf(step) - 1];
  const goTo = (next: SetupStep) => {
    setSavedStep(next);
    storeStep(next);
  };
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  // The project setup brought in last; it is the one to open at the end.
  const [broughtIn, setBroughtIn] = useState<ScopedProjectRef | null>(null);
  const [storedSelection, storeSelection] = useLocalStorage(
    welcomeImportSelectionKey(environmentId),
    null,
    StoredWelcomeImportSelection,
  );
  // Agent history is read only after the user asks: a saved selection or the Settings import shortcut.
  const [scanRequested, setScanRequested] = useState(
    () => storedSelection !== null || reviewProjects,
  );
  const scans = useProjectScans(scanRequested ? [environmentId] : []);
  // The page keeps its own copy, so a failed write (a full quota) cannot undo a choice.
  const [importSelection, setImportSelectionState] = useState(storedSelection);
  const setImportSelection = (next: WelcomeImportSelection | null) => {
    setImportSelectionState(next);
    storeSelection(next);
  };
  const [isImporting, setIsImporting] = useState(false);
  // One press reads the history and imports what is recent; a restart comes back to the list.
  const importWhenReadRef = useRef(false);
  const [isChoosing, setIsChoosing] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  // True during an import and until the landing; leaving earlier would drop the import or the landing.
  const holdPageRef = useRef(false);
  useBlocker({
    shouldBlockFn: () => {
      if (!holdPageRef.current) return false;
      toastManager.add({
        id: "welcome-finishing",
        type: "info",
        title: gt`Finishing setup`,
        description: gt`One moment.`,
      });
      return true;
    },
    // Electron cancels a quit silently when unload is blocked. A later visit resumes the import.
    enableBeforeUnload: false,
  });
  const finishingPromiseRef = useRef<Promise<boolean> | null>(null);
  // Starting before the project list loads, or while it is hidden, keeps saved picks, such as an
  // import a quit cut short.
  const keepChoicesRef = useRef(false);
  const completionErrorToastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);
  const finish = (target?: Parameters<typeof onDone>[0]) => {
    if (finishingPromiseRef.current !== null) return finishingPromiseRef.current;
    if (completionErrorToastIdRef.current !== null) {
      toastManager.close(completionErrorToastIdRef.current);
      completionErrorToastIdRef.current = null;
    }

    holdPageRef.current = true;
    setIsFinishing(true);
    if (onlyStep === null) markTourOffered();
    const completion = completeOnboarding({
      throughSetup: true,
      passedPermissions: step !== "look",
    })
      .then(async () => {
        if (completionErrorToastIdRef.current !== null) {
          toastManager.close(completionErrorToastIdRef.current);
          completionErrorToastIdRef.current = null;
        }
        // Release before onDone so its own navigation is not blocked.
        holdPageRef.current = false;
        await onDone(target);
        storeStep(null);
        if (!keepChoicesRef.current) setImportSelection(null);
        return true;
      })
      .catch(() => {
        holdPageRef.current = false;
        const errorToast = {
          type: "error",
          title: gt`Could not finish setup`,
          description: gt`Your settings could not be saved. Try again.`,
        } as const;
        if (completionErrorToastIdRef.current === null) {
          completionErrorToastIdRef.current = toastManager.add(errorToast);
        } else {
          toastManager.update(completionErrorToastIdRef.current, errorToast);
        }
        return false;
      })
      .finally(() => {
        if (finishingPromiseRef.current === completion) {
          finishingPromiseRef.current = null;
          setIsFinishing(false);
        }
      });
    finishingPromiseRef.current = completion;
    return completion;
  };
  const projectImport = useProjectImport({
    scans,
    importSelection,
    onImportSelectionChange: setImportSelection,
    isImporting,
    setIsImporting,
    holdPageRef,
    onDone: (projectRef, complete) => {
      if (projectRef !== undefined) setBroughtIn(projectRef);
      // What failed stays checked, so that choosing again tries it again.
      if (complete) projectImport.setSelectedKeys(new Set());
      setIsChoosing(false);
    },
  });
  const selected = projectImport.canWrite ? projectImport.selected : [];
  const newCount = selected.filter(projectImport.isNew).length;
  const keepUnreadChoices = () => {
    keepChoicesRef.current = scans.some((scan) => scan.data === null);
  };
  const runImport = useStableCallback(() => {
    keepUnreadChoices();
    // Stored now, so after a restart mid-import these stay checked even once they exist.
    projectImport.setSelectedKeys(new Set(selected.map((candidate) => candidate.key)));
    void projectImport.runImport(selected);
  });
  const scan = scans[0];
  const isLooking = scan !== undefined && scan.error === null && scan.data === null;
  const choose = () => {
    setScanRequested(true);
    setIsChoosing(true);
  };
  const importAll = useStableCallback(() => {
    setScanRequested(true);
    importWhenReadRef.current = true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the one Import button waits for the history to be read, then imports what is recent
  useEffect(() => {
    if (!importWhenReadRef.current || scan === undefined || isLooking) return;
    importWhenReadRef.current = false;
    if (scan.error === null && selected.length > 0) runImport();
  }, [isLooking, runImport, scan, selected.length]);
  const { make, withError } = useSampleTour();
  const [sampleParent, setSampleParent] = useState<string | null>(null);
  const [sampleProblem, setSampleProblem] = useState<string | null>(null);
  const [isMakingSample, setIsMakingSample] = useState(false);
  const trySample = useStableCallback(async () => {
    setIsMakingSample(true);
    setSampleProblem(null);
    const sample = await make(
      environmentId,
      sampleParent === null ? {} : { parentPath: sampleParent },
    ).catch(() => gt`The sample project could not be opened. Try again.`);
    if (typeof sample === "string") {
      setSampleProblem(sample);
      if (onlyStep === null) goTo("try");
      else toastManager.add({ type: "error", title: gt`Sample project`, description: sample });
    } else {
      const ready = await withError(environmentId, sample);
      if (ready !== null) {
        keepUnreadChoices();
        await finish({ sample: ready });
      }
    }
    setIsMakingSample(false);
  });
  const [folder, setFolder] = useState<ChosenFolder | null>(null);
  const leave = useStableCallback((target?: Parameters<typeof onDone>[0]) => {
    keepUnreadChoices();
    void finish(target);
  });
  const os = serverConfig?.environment.platform.os;
  const openFolder = useOpenFolder(environmentId, os ?? "");
  const [isOpening, setIsOpening] = useState(false);
  const open = async ({ path }: Pick<ChosenFolder, "path">) => {
    setIsOpening(true);
    const projectRef = await openFolder(path);
    setIsOpening(false);
    if (projectRef !== null) leave(projectRef);
  };
  const pickFolder = window.desktopBridge?.pickFolder;
  // A Windows app over a Linux server would hand it a path that the server cannot read.
  const picksNative =
    isPrimary &&
    pickFolder !== undefined &&
    isWindowsPlatform(navigator.platform) === (os === "windows");
  const pickNative = async () => {
    const path = await pickFolder?.().catch(() => null);
    if (path) await open({ path });
  };
  const recent = projects
    .filter(({ archivedAt }) => archivedAt == null)
    .slice(0, 5)
    .map((project) => ({ path: project.workspaceRoot, name: project.title }));
  const close =
    onCancel === undefined
      ? undefined
      : () => {
          if (onlyStep === null) storeStep(null);
          onCancel();
        };

  const next: SetupAction = {
    label: continueLabel,
    onClick: () => {
      if (nextStep !== undefined) goTo(nextStep);
    },
  };
  const back: SetupAction | null =
    previousStep !== undefined
      ? {
          label: gt({ context: "button, goes to the previous setup step" })`Back`,
          onClick: () => goTo(previousStep),
        }
      : onlyStep !== null && close !== undefined
        ? { label: <T context="verb, leaves without importing">Back</T>, onClick: close }
        : null;

  const start: SetupAction = {
    label:
      isFinishing || isOpening
        ? gt`Starting…`
        : folder !== null
          ? gt`Open ${{ folder: folder.name }}`
          : broughtIn !== null
            ? gt`Start a new chat`
            : gt`Start without a folder`,
    onClick: () => (folder !== null ? void open(folder) : leave(broughtIn ?? "without-folder")),
    disabled: isOpening,
  };
  const hasResults = projectImport.results !== null && !isChoosing;
  const canImport =
    scan === undefined ? sourceCount > 0 : isLooking || (!hasResults && selected.length > 0);

  const importAction: SetupAction | null = isImporting
    ? { label: gt`Importing…`, onClick: runImport, disabled: true }
    : canImport
      ? {
          label:
            scan === undefined || isLooking
              ? gt`Import projects and chats`
              : newCount === 0
                ? gt`Import chats`
                : gt`${plural(
                    { count: newCount },
                    {
                      one: part`Import ${{ count: newCount }} project`,
                      other: part`Import ${{ count: newCount }} projects`,
                    },
                  )}`,
          onClick: scan === undefined ? importAll : runImport,
          disabled: isLooking,
        }
      : null;

  const views: Record<
    SetupStep,
    {
      readonly title: string;
      readonly sentence: string;
      readonly drawing: ReactNode;
      readonly main: SetupAction;
      readonly second?: SetupAction;
      readonly skip: SetupAction | null;
    }
  > = {
    look: {
      title: gt`Welcome to Fox`,
      sentence: gt`Tell an agent what to change in your code. See every change, keep it or undo it. First, pick how Fox looks.`,
      drawing: null,
      main: next,
      skip: { label: gt`Skip setup`, onClick: close ?? (() => leave()) },
    },
    agents: {
      title:
        offersPermissions && onlyStep === null
          ? gt`Agents and permissions`
          : isPrimary
            ? gt`Set up an agent`
            : gt`Set up an agent on ${{ computer: label }}`,
      sentence: agentReady
        ? gt`${plural(
            { count: readyCount },
            {
              one: part`${{ count: readyCount }} agent is ready. You can add more now or later.`,
              other: part`${{ count: readyCount }} agents are ready. You can add more now or later.`,
            },
          )}`
        : offersOpenCode
          ? gt`An agent is a program that reads and changes your code when you ask. Connect one with your own account, or start free with OpenCode.`
          : gt`An agent is a program that reads and changes your code when you ask. Connect one with your own account.`,
      drawing: offersPermissions ? null : (
        <div className="max-md:hidden [@media(max-height:740px)]:hidden">
          <AgentsDrawing agents={firstClass} />
        </div>
      ),
      main:
        onlyStep === null
          ? next
          : {
              label: continueLabel,
              onClick:
                startsChat && hadAgent === false
                  ? () => leave("new-chat")
                  : (close ?? (() => leave())),
              disabled: !agentReady,
            },
      ...(agentReady || !sampleOffered || (onlyStep !== null && wasSampleTried)
        ? {}
        : {
            second: {
              label: isMakingSample
                ? gt`Preparing the sample…`
                : gt`Try a sample first, no account needed`,
              onClick: () => void trySample(),
            },
          }),
      skip:
        !agentReady && onlyStep !== null && close === undefined
          ? { label: gt`Start without an agent`, onClick: () => leave() }
          : null,
    },
    try: {
      title: gt`Try Fox with a sample project`,
      sentence: agentReady
        ? gt`A small made-up web page with one error. It takes about four minutes.`
        : gt`A small made-up web page with one error. No agent is ready, so you see a recorded example.`,
      drawing: null,
      main: {
        label: isMakingSample ? gt`Preparing the sample…` : gt`Try the sample project`,
        onClick: () => void trySample(),
      },
      second: { label: gt`Open my own project`, onClick: () => goTo("work") },
      skip: { label: gt`Not now`, onClick: () => leave() },
    },
    work:
      onlyStep === "work"
        ? {
            title: gt`Bring your work`,
            sentence: gt`Continue the projects and chats you started in other apps.`,
            drawing: null,
            main: importAction ?? {
              label: gt({ context: "button, ends the import" })`Done`,
              onClick: () => leave(broughtIn ?? undefined),
            },
            skip: null,
          }
        : {
            title: gt`Open a folder`,
            sentence: gt`Agents work in the folder you open.`,
            drawing: null,
            main: start,
            skip:
              folder === null && broughtIn === null
                ? null
                : { label: gt`Start without a folder`, onClick: () => leave("without-folder") },
          },
  };
  const view = views[step];

  return (
    <SetupFrame
      steps={steps}
      step={step}
      onStep={goTo}
      busy={isImporting || isFinishing || isOpening || isMakingSample}
      title={view.title}
      sentence={view.sentence}
      drawing={view.drawing}
      width={WIDTH[step]}
      back={back}
      skip={view.skip}
      main={view.main}
      second={view.second}
      note={
        step === "agents" && !agentReady
          ? onlyStep === null
            ? gt`No agent is ready yet. You can continue without one and connect it later.`
            : gt`You can continue as soon as an agent is ready.`
          : step === "look" && permission
            ? gt`What agents may do if you skip: ${{ mode: permission.label }}. ${{ meaning: permission.description }}`
            : null
      }
      canClose={!isImporting && !isFinishing}
      onClose={onlyStep === null ? close : undefined}
      // Skipping all of setup takes the button; Escape only ever leaves one step.
      onEscape={
        onlyStep !== null ? close : nextStep === undefined ? undefined : () => goTo(nextStep)
      }
    >
      {step === "look" ? <LookStep ghostty={ghostty} /> : null}
      {step === "try" ? (
        <SampleFolder
          environmentId={environmentId}
          parentPath={sampleParent}
          problem={sampleProblem}
          disabled={isMakingSample || isFinishing}
          onChange={setSampleParent}
        />
      ) : null}
      {step === "work" ? (
        <>
          {onlyStep === null ? (
            <FolderChooser
              environmentId={environmentId}
              recent={recent}
              disabled={isImporting || isFinishing || isOpening}
              onChange={setFolder}
              onOpen={(chosen) => void open(chosen)}
              onPickNative={picksNative ? () => void pickNative() : null}
              onClone={() => leave("clone")}
            />
          ) : null}
          {onlyStep === null ? (
            <NewProjectButton
              environmentId={environmentId}
              disabled={isImporting || isFinishing || isOpening}
              onCreated={(project) => leave(project)}
            />
          ) : null}
          <WorkStep
            environmentId={environmentId}
            scan={scan}
            isLooking={isLooking}
            isChoosing={isChoosing}
            onChoose={choose}
            projectImport={projectImport}
            isImporting={isImporting}
            importAction={onlyStep === null ? importAction : null}
          />
        </>
      ) : null}
      {/* Stays mounted, so installs and sign-ins go on while the person is on another step. */}
      {onlyStep === "work" ? null : (
        <div
          hidden={step !== "agents"}
          className={
            onlyStep === null
              ? "grid grid-cols-1 items-start gap-4 md:grid-cols-[minmax(0,1fr)_16rem]"
              : "mx-auto max-w-xl"
          }
        >
          <div>
            <AgentsStep
              environmentId={environmentId}
              label={label}
              isPrimary={isPrimary}
              setupInstanceId={setupInstanceId}
              onImportSourceEnabled={() => scans[0]?.refresh()}
            />
            {isPrimary && onlyStep === null ? (
              <QuitActionSetting setupEnvironmentId={environmentId} />
            ) : null}
          </div>
          {onlyStep === null ? (
            <div className="space-y-4 max-md:order-first">
              <PermissionChoice environmentId={environmentId} />
              {offersPermissions ? <MacPermissionsTile environmentId={environmentId} /> : null}
            </div>
          ) : null}
        </div>
      )}
      {step === "look" || onlyStep !== null ? (
        <TelemetryNotice environmentId={environmentId} />
      ) : null}
    </SetupFrame>
  );
}
