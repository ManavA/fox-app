import { AuthAccessReadScope, AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useBlocker } from "@tanstack/react-router";
import { T, useGT, plural, part } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useStableCallback } from "../../hooks/useStableCallback";
import { completeOnboarding } from "../../onboarding/firstRun";
import {
  applicableSetupSteps,
  resolveSetupStep,
  type SetupStep,
} from "../../onboarding/setupSteps.logic";
import { useProjectScans } from "../../onboarding/useProjectScans";
import { welcomeOffersPhone } from "../../onboarding/welcomePage.logic";
import {
  setupStepKey,
  StoredSetupStep,
  StoredWelcomeImportSelection,
  type WelcomeImportSelection,
  welcomeImportSelectionKey,
} from "../../onboarding/welcomeState";
import { useProjects } from "../../state/entities";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { useEnvironmentScope } from "../../state/session";
import { toastManager } from "../ui/toast";
import { AgentsStep } from "./steps/AgentsStep";
import { MacPermissionsTile, useOffersMacPermissions } from "./steps/MacPermissionsTile";
import { ColorsStep } from "./steps/ColorsStep";
import { LookStep } from "./steps/LookStep";
import { PhoneStep } from "./steps/PhoneStep";
import { ReadyStep } from "./steps/ReadyStep";
import { AgentsDrawing, PhoneDrawing, FoxDrawing } from "./steps/SetupDrawings";
import { continueLabel, SetupFrame, type SetupAction } from "./steps/SetupFrame";
import { TelemetryNotice } from "./steps/TelemetryNotice";
import { useGhosttyLook } from "./steps/useGhosttyLook";
import { useProjectImport } from "./steps/useProjectImport";
import { useWelcomeAgents } from "./steps/useWelcomeAgents";
import { WorkStep } from "./steps/WorkStep";

const WIDTH = {
  welcome: "narrow",
  look: "tiles",
  colors: "grid",
  work: "tiles",
  agents: "list",
  phone: "narrow",
  ready: "narrow",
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
}: {
  readonly environmentId: EnvironmentId;
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
  // Leaves without importing or finishing setup, such as back to Settings.
  readonly onCancel?: (() => void) | undefined;
  readonly reviewProjects?: boolean;
  // An agent to start setting up on arrival, such as from a chat banner's Set up button.
  readonly setupInstanceId?: ProviderInstanceId | undefined;
}) {
  const environments = useEnvironmentIdentities();
  const gt = useGT();
  const label =
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    gt`this computer`;
  const { readyCount, firstClass } = useWelcomeAgents(environmentId);
  const agentReady = readyCount > 0;
  // Projects and the phone wait for an agent, unless Settings opened the page to import projects.
  const projectsOpen = agentReady || reviewProjects;
  // The phone and `fox-app` on PATH belong to the primary computer, so only it offers them.
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const showPhone = welcomeOffersPhone({
    isPrimary,
    canPair: canReadAccess && canWriteAccess,
    policy: useManagedPolicy(environmentId),
  });
  const offersPermissions = useOffersMacPermissions(environmentId, isPrimary);
  const onlyStep = reviewProjects ? "work" : setupInstanceId === undefined ? null : "agents";
  const ghostty = useGhosttyLook(onlyStep === null);
  const [storedStep, storeStep] = useLocalStorage(
    setupStepKey(environmentId),
    null,
    StoredSetupStep,
  );
  // As with the choices below, a failed write cannot hold setup on a step.
  const [savedStep, setSavedStep] = useState(storedStep);
  const steps: ReadonlyArray<SetupStep> =
    onlyStep === null
      ? applicableSetupSteps({
          // Ready asks for this step by name, also when nothing was found.
          work: agentReady || ghostty.look !== null || savedStep === "work",
          phone: showPhone,
        })
      : [onlyStep];
  const step = onlyStep ?? resolveSetupStep(steps, savedStep);
  const nextStep = steps[steps.indexOf(step) + 1];
  const previousStep = steps[steps.indexOf(step) - 1];
  const goTo = (next: SetupStep) => {
    setSavedStep(next);
    storeStep(next);
  };
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  // The project setup brought in last; it is the one to open at the end.
  const [broughtIn, setBroughtIn] = useState<ScopedProjectRef | null>(null);
  const [indexed, setIndexed] = useState<ScopedProjectRef | null>(null);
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
  const [isFoxdbIndexing, setIsFoxdbIndexing] = useState(false);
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
  const reportImport = (importWarning: string | undefined, importedThreadCount: number) => {
    if (importWarning) {
      toastManager.add({
        type: "warning",
        title: gt`Some history was not imported`,
        description: importWarning,
        timeout: 0,
      });
    } else if (importedThreadCount > 0) {
      toastManager.add({
        type: "success",
        title: gt`${plural(
          { count: importedThreadCount },
          {
            one: part`Imported ${{ count: importedThreadCount }} thread`,
            other: part`Imported ${{ count: importedThreadCount }} threads`,
          },
        )}`,
      });
    }
  };
  const finish = (
    projectRef?: ScopedProjectRef,
    importWarning?: string,
    importedThreadCount = 0,
  ) => {
    if (finishingPromiseRef.current !== null) return finishingPromiseRef.current;
    if (completionErrorToastIdRef.current !== null) {
      toastManager.close(completionErrorToastIdRef.current);
      completionErrorToastIdRef.current = null;
    }

    holdPageRef.current = true;
    setIsFinishing(true);
    const completion = completeOnboarding({ throughSetup: true })
      .then(async () => {
        if (completionErrorToastIdRef.current !== null) {
          toastManager.close(completionErrorToastIdRef.current);
          completionErrorToastIdRef.current = null;
        }
        // Release before onDone so its own navigation is not blocked.
        holdPageRef.current = false;
        await onDone(projectRef);
        storeStep(null);
        if (!keepChoicesRef.current) setImportSelection(null);
        reportImport(importWarning, importedThreadCount);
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
    onDone: async (projectRef, importWarning, importedThreadCount = 0) => {
      if (onlyStep !== null) {
        await finish(projectRef, importWarning, importedThreadCount);
        return;
      }
      holdPageRef.current = false;
      if (projectRef !== undefined) setBroughtIn(projectRef);
      // What failed stays checked, so coming back to this step tries it again.
      // The others keep the choice that was made for them.
      if (!importWarning) projectImport.setSelectedKeys(new Set());
      reportImport(importWarning, importedThreadCount);
      if (nextStep !== undefined) goTo(nextStep);
    },
  });
  // Without import permission, or while the projects are hidden, starting skips them.
  const selected = projectImport.canWrite && projectsOpen ? projectImport.selected : [];
  const newCount = selected.filter(projectImport.isNew).length;
  const keepUnreadChoices = () => {
    keepChoicesRef.current =
      scans.some((scan) => scan.data === null) ||
      (!projectsOpen && projectImport.selected.length > 0);
  };
  const runImport = useStableCallback(() => {
    keepUnreadChoices();
    if (selected.length === 0) {
      projectImport.finishAfterImport();
      return;
    }
    // Stored now, so after a restart mid-import these stay checked even once they exist.
    projectImport.setSelectedKeys(new Set(selected.map((candidate) => candidate.key)));
    void projectImport.runImport(selected);
  });
  const landing =
    broughtIn ?? (projects[0] ? scopeProjectRef(environmentId, projects[0].id) : undefined);
  const titleOf = (ref: ScopedProjectRef | null | undefined) =>
    projects.find((project) => project.id === ref?.projectId)?.title ?? null;
  const leave = useStableCallback((projectRef?: ScopedProjectRef) => {
    keepUnreadChoices();
    void finish(projectRef);
  });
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
  const skip: SetupAction = { ...next, label: gt`Skip this step` };
  const back: SetupAction | null =
    previousStep !== undefined
      ? {
          label: gt({ context: "button, goes to the previous setup step" })`Back`,
          onClick: () => goTo(previousStep),
        }
      : onlyStep !== null && close !== undefined
        ? { label: <T context="verb, leaves without importing">Back</T>, onClick: close }
        : null;

  const views: Record<
    SetupStep,
    {
      readonly title: string;
      readonly sentence: string;
      readonly drawing: ReactNode;
      readonly main: SetupAction;
      readonly skip: SetupAction | null;
    }
  > = {
    welcome: {
      title: gt`Make Fox yours`,
      sentence: gt`Pick a look, connect an agent and bring in your projects. You can skip any step.`,
      drawing: <FoxDrawing />,
      main: { ...next, label: gt`Start setup` },
      skip: { label: gt`Skip for now`, onClick: close ?? (() => leave()) },
    },
    look: {
      title: gt`Choose your look`,
      sentence: gt`Every choice changes Fox right away.`,
      drawing: null,
      main: next,
      skip: null,
    },
    colors: {
      title: gt`Choose your colors`,
      sentence: gt`Point at a theme to see all of Fox in it. Click to keep it.`,
      drawing: null,
      main: next,
      skip: null,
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
        : gt`This is the one step you need for chatting. Fox works with the agents you already pay for.`,
      drawing: offersPermissions ? null : (
        <div className="[@media(max-height:740px)]:hidden">
          <AgentsDrawing agents={firstClass} />
        </div>
      ),
      main:
        onlyStep === null
          ? { ...next, disabled: !agentReady }
          : {
              label: gt({ context: "button, ends agent setup" })`Done`,
              onClick: close ?? (() => leave()),
              disabled: !agentReady,
            },
      skip: agentReady
        ? null
        : onlyStep === null
          ? skip
          : close === undefined
            ? { label: gt`Start without an agent`, onClick: () => leave() }
            : null,
    },
    work: {
      title: gt`Bring your work`,
      sentence: gt`Continue the projects and chats you started in other apps.`,
      drawing: null,
      main: isImporting
        ? { ...next, label: selected.length > 0 ? gt`Importing…` : gt`Starting…` }
        : selected.length > 0
          ? {
              label:
                newCount === 0
                  ? gt`Import threads`
                  : gt`${plural(
                      { count: newCount },
                      {
                        one: part`Import ${{ count: newCount }} project`,
                        other: part`Import ${{ count: newCount }} projects`,
                      },
                    )}`,
              onClick: runImport,
            }
          : onlyStep === null
            ? next
            : {
                label: gt({ context: "verb, finishes setup" })`Start`,
                onClick: runImport,
                disabled: !agentReady,
              },
      skip:
        onlyStep === null
          ? selected.length > 0
            ? skip
            : null
          : agentReady
            ? null
            : { label: gt`Start without an agent`, onClick: runImport },
    },
    phone: {
      title: gt`Take Fox with you`,
      sentence: gt`Follow your agents and answer them from your phone or tablet.`,
      drawing: <PhoneDrawing />,
      main: next,
      skip: null,
    },
    ready: {
      title: agentReady ? gt`Fox is ready` : gt`One thing is missing`,
      sentence: agentReady
        ? gt`You can change all of this later. Search for "setup" to come back here.`
        : gt`Fox needs an agent to chat. You can look around first and add one later.`,
      drawing: <FoxDrawing landing />,
      main: {
        label: isFinishing
          ? gt`Starting…`
          : !agentReady
            ? gt`Start without an agent`
            : gt`Start a new thread`,
        onClick: () => leave(landing),
      },
      skip: !agentReady
        ? { label: gt`Set up an agent`, onClick: () => goTo("agents") }
        : landing === undefined
          ? { label: gt`Add a project first`, onClick: () => goTo("work") }
          : null,
    },
  };
  const view = views[step];

  return (
    <SetupFrame
      steps={steps}
      step={step}
      onStep={goTo}
      busy={isImporting || isFoxdbIndexing || isFinishing}
      title={view.title}
      sentence={view.sentence}
      drawing={view.drawing}
      width={WIDTH[step]}
      back={back}
      skip={view.skip}
      main={view.main}
      canClose={!isImporting && !isFinishing}
      onClose={onlyStep === null ? close : undefined}
      // Skipping all of setup takes the button; Escape only ever leaves one step.
      onEscape={
        onlyStep === null
          ? (step === "welcome" || view.skip === null ? next : view.skip).onClick
          : close
      }
    >
      {step === "look" ? <LookStep /> : null}
      {step === "colors" ? <ColorsStep ghostty={ghostty} /> : null}
      {step === "work" ? (
        <WorkStep
          environmentId={environmentId}
          importOnly={onlyStep !== null}
          agentReady={agentReady}
          scan={scans[0]}
          scanRequested={scanRequested}
          onScan={() => setScanRequested(true)}
          projectImport={projectImport}
          isImporting={isImporting}
          isIndexing={isFoxdbIndexing}
          setIsIndexing={setIsFoxdbIndexing}
          onIndexed={(project) => {
            setBroughtIn(project);
            setIndexed(project);
          }}
          indexedProject={titleOf(indexed)}
          onAgents={() => goTo("agents")}
          ghostty={ghostty}
        />
      ) : null}
      {step === "phone" ? <PhoneStep environmentId={environmentId} /> : null}
      {step === "ready" ? <ReadyStep /> : null}
      {/* Stays mounted, so installs and sign-ins go on while the person is on another step. */}
      {onlyStep === "work" ? null : (
        <div
          hidden={step !== "agents"}
          className={
            offersPermissions && onlyStep === null
              ? "grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_16rem]"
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
          </div>
          {offersPermissions && onlyStep === null ? (
            <MacPermissionsTile environmentId={environmentId} />
          ) : null}
        </div>
      )}
      {step === "welcome" || onlyStep !== null ? (
        <TelemetryNotice environmentId={environmentId} />
      ) : null}
    </SetupFrame>
  );
}
