import { useAtomValue } from "@effect/atom-react";
import {
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useBlocker } from "@tanstack/react-router";
import { T, useGT, plural, part } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { completeOnboarding } from "../../onboarding/firstRun";
import { welcomeOffersPhone } from "../../onboarding/welcomePage.logic";
import {
  StoredWelcomeImportSelection,
  type WelcomeImportSelection,
  welcomeImportSelectionKey,
} from "../../onboarding/welcomeState";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { useProjectScans } from "../../onboarding/useProjectScans";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { Button, InlineButton } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { FoxdbSetup } from "./FoxdbSetup";
import { AgentsSection } from "./steps/AgentsStep";
import { ComputerSection } from "./steps/ComputerStep";
import { PhoneSection } from "./steps/PhoneStep";
import { TelemetryNotice } from "./steps/TelemetryNotice";
import { useProjectImport } from "./steps/useProjectImport";
import { useWelcomeAgents } from "./steps/useWelcomeAgents";
import { WelcomeSection } from "./steps/WelcomeSection";
import { FindProjectsSection, MoreChatsRow, ProjectsSection } from "./steps/WorkStep";

/**
 * First-run page for one computer: its agents, the projects found in agent history, and the
 * phone app. Every part is optional except one ready agent to start chatting.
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
  const { readyCount } = useWelcomeAgents(environmentId);
  const agentReady = readyCount > 0;
  // Projects and the phone wait for an agent, unless Settings opened the page to import projects.
  const projectsOpen = agentReady || reviewProjects;
  // The phone and `fox-app` on PATH belong to the primary computer, so only it offers them.
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  // The same access Settings → Sharing & access checks.
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const showPhone = welcomeOffersPhone({
    isPrimary,
    cloud: hasCloudPublicConfig(),
    canShare: canReadRelay && canWriteRelay,
    policy: useManagedPolicy(environmentId),
  });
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
  const canRunFoxdb = useAtomValue(projectEnvironment.foxdbIndex.permissionAtom(environmentId));
  const canOpenProject = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // True from Start until the landing; leaving earlier would drop the import or the landing.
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
    const completion = completeOnboarding()
      .then(async () => {
        if (completionErrorToastIdRef.current !== null) {
          toastManager.close(completionErrorToastIdRef.current);
          completionErrorToastIdRef.current = null;
        }
        // Release before onDone so its own navigation is not blocked.
        holdPageRef.current = false;
        await onDone(projectRef);
        if (!keepChoicesRef.current) setImportSelection(null);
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
    onDone: finish,
  });
  // Without import permission, or while the projects are hidden, starting skips them.
  const selected = projectImport.canWrite && projectsOpen ? projectImport.selected : [];
  const newCount = selected.filter(projectImport.isNew).length;
  const start = () => {
    if (isFoxdbIndexing) return;
    keepChoicesRef.current =
      scans.some((scan) => scan.data === null) ||
      (!projectsOpen && projectImport.selected.length > 0);
    if (selected.length === 0) {
      projectImport.finishAfterImport();
      return;
    }
    // Stored now, so after a restart mid-import these stay checked even once they exist.
    projectImport.setSelectedKeys(new Set(selected.map((candidate) => candidate.key)));
    void projectImport.runImport(selected);
  };
  const cancelable = onCancel !== undefined;
  const cancel = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (isImporting || holdPageRef.current) return;
    onCancel?.();
  });
  // On window so popups and the sign-in terminal, which handle Escape on document, go first.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Escape anywhere on the page, including with nothing focused
  useEffect(() => {
    if (!cancelable) return;
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [cancelable]);

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Welcome`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-6 pt-12 pb-8 sm:pt-20">
            <AgentsSection
              environmentId={environmentId}
              label={label}
              isPrimary={isPrimary}
              setupInstanceId={setupInstanceId}
              onImportSourceEnabled={() => scans[0]?.refresh()}
            />
            {projectsOpen ? (
              <div id={`projects:${environmentId}`}>
                {scanRequested ? (
                  <ProjectsSection
                    environmentId={environmentId}
                    scan={scans[0]}
                    projectImport={projectImport}
                    isImporting={isImporting}
                    initiallyReviewing={reviewProjects}
                  />
                ) : (
                  <FindProjectsSection
                    environmentId={environmentId}
                    disabled={isImporting}
                    onFind={() => setScanRequested(true)}
                  />
                )}
                {reviewProjects ? null : (
                  <MoreChatsRow environmentId={environmentId} disabled={isImporting} />
                )}
              </div>
            ) : null}
            {reviewProjects || !canRunFoxdb || !canOpenProject ? null : (
              <WelcomeSection title="FoxDB">
                <FoxdbSetup
                  environmentId={environmentId}
                  disabled={isImporting}
                  indexing={isFoxdbIndexing}
                  setIndexing={setIsFoxdbIndexing}
                  onOpen={finish}
                />
              </WelcomeSection>
            )}
            {reviewProjects || !isElectron || !isPrimary ? null : (
              <ComputerSection environmentId={environmentId} disabled={isImporting} />
            )}
            {projectsOpen && showPhone ? <PhoneSection environmentId={environmentId} /> : null}
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
              {projectsOpen ? (
                <span />
              ) : (
                <span className="text-sm text-muted-foreground/60">
                  {gt`Projects · after your first agent is ready`}
                </span>
              )}

              <div className="flex items-center gap-3">
                {onCancel === undefined ? null : (
                  <InlineButton tone="muted" disabled={isImporting} onClick={onCancel}>
                    <T context="verb, leaves without importing">Back</T>
                  </InlineButton>
                )}
                {agentReady ? null : (
                  <InlineButton
                    tone="muted"
                    disabled={isImporting || isFoxdbIndexing}
                    onClick={start}
                  >
                    <T>Start without an agent</T>
                  </InlineButton>
                )}
                <Button disabled={!agentReady || isImporting || isFoxdbIndexing} onClick={start}>
                  {isImporting
                    ? selected.length > 0
                      ? gt`Importing…`
                      : gt`Starting…`
                    : newCount > 0
                      ? gt`${plural(
                          { count: newCount },
                          {
                            one: part`Import ${{ count: newCount }} project and start`,
                            other: part`Import ${{ count: newCount }} projects and start`,
                          },
                        )}`
                      : selected.length > 0
                        ? gt`Import threads and start`
                        : gt({ context: "verb, finishes setup" })`Start`}
                </Button>
              </div>
            </div>
            <TelemetryNotice environmentId={environmentId} />
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
