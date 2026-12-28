import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { projectEnvironment } from "../../../state/projects";
import { useEnvironmentScope } from "../../../state/session";
import { FoxdbSetup } from "../FoxdbSetup";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { withProviderUsageAccess } from "@t3tools/contracts/providerInstance";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { CheckIcon, ChevronDownIcon, DownloadIcon, FolderSearchIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { useState } from "react";
import { APP_BASE_NAME } from "../../../branding";
import { openImport } from "../../../importDialogStore";
import { usePersistEnvironmentProviderInstanceMutation } from "../../../hooks/useSettings";
import { useProjectScans } from "../../../onboarding/useProjectScans";
import { RowIcon } from "../WelcomeAgentSetup";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { ScrollArea } from "../../ui/scroll-area";
import { toastManager } from "../../ui/toast";
import { cn } from "../../../lib/utils";
import { TerminalLookRow } from "../../settings/TerminalLookCard";
import { ImportCandidateList, useImportSourcesLabel } from "../../import/ImportCandidateList";
import type { GhosttyLook } from "./useGhosttyLook";
import type { useProjectImport } from "./useProjectImport";
import { isImportSource, useWelcomeAgents } from "./useWelcomeAgents";
import { SetupCard } from "./SetupCard";

const SCAN_LIMIT_MESSAGE = msg(
  "Scan limit reached. Some projects or conversations may be missing.",
);

/** The page itself offers only recent projects; the dialog has the rest. */
function MoreChatsRow({
  environmentId,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
}) {
  return (
    <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3">
      <RowIcon>
        <DownloadIcon className="size-4" />
      </RowIcon>
      <span className="min-w-0 flex-1 text-sm text-muted-foreground">
        <T>You can also import older chats, and chats from the ChatGPT and Claude websites.</T>
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => openImport(environmentId)}
      >
        <T>Import more chats</T>
      </Button>
    </div>
  );
}

/** Asks before reading agent history: one click finds projects and can also allow usage stats. */
function FindProjectsSection({
  environmentId,
  disabled,
  onFind,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onFind: () => void;
}) {
  const gt = useGT();
  const { label: importSourcesLabel, count: importSourceCount } =
    useImportSourcesLabel(environmentId);
  const { providers, serverConfig } = useWelcomeAgents(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [includeUsage, setIncludeUsage] = useState(true);
  const usageCheckboxId = `welcome-usage-access-${environmentId}`;
  const find = async () => {
    onFind();
    if (!includeUsage || !serverConfig) return;
    const results = await Promise.all(
      (providers ?? []).flatMap((provider) => {
        if (!provider.enabled || !isImportSource(provider.driver)) return [];
        const instance = serverConfig.settings.providerInstances[provider.instanceId];
        if (instance?.usageAccess !== undefined) return [];
        return [
          persistProviderInstance({
            operation: "upsert",
            instanceId: provider.instanceId,
            instance: withProviderUsageAccess(instance, provider.driver, "allowed"),
          }),
        ];
      }),
    );
    // Discovery goes ahead either way; Usage asks again for any agent that did not save.
    if (results.some((result) => result._tag === "Failure" && !isAtomCommandInterrupted(result))) {
      toastManager.add({ type: "error", title: gt`Could not save usage access` });
    }
  };
  if (importSourceCount === 0) return null;
  return (
    <SetupCard title={gt`Projects`}>
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 py-1">
        <RowIcon>
          <FolderSearchIcon className="size-4" />
        </RowIcon>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-foreground">
            <T>Bring in your projects</T>
          </span>
          <span className="block text-xs text-muted-foreground">
            <T>
              <Var>{APP_BASE_NAME}</Var> can read your <Var>{importSourcesLabel}</Var> session
              history to find the folders you worked in, and their git remotes.
            </T>
          </span>
        </span>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => void find()}>
          <T>Find my projects</T>
        </Button>
      </div>
      <label htmlFor={usageCheckboxId} className="flex items-center gap-3 py-1 ps-8 text-xs">
        <RowIcon>
          <Checkbox
            id={usageCheckboxId}
            checked={includeUsage}
            disabled={disabled}
            onCheckedChange={(checked) => setIncludeUsage(Boolean(checked))}
          />
        </RowIcon>
        <span className="text-muted-foreground">
          <T>
            Also show my usage stats from these agents, which can read their sign-in to check limits
          </T>
        </span>
      </label>
    </SetupCard>
  );
}

function ProjectsSection({
  environmentId,
  scan,
  projectImport,
  isImporting,
  initiallyReviewing,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: ReturnType<typeof useProjectScans>[number] | undefined;
  readonly projectImport: ReturnType<typeof useProjectImport>;
  readonly isImporting: boolean;
  readonly initiallyReviewing: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { label: importSourcesLabel } = useImportSourcesLabel(environmentId);
  const [reviewing, setReviewing] = useState(initiallyReviewing);
  const {
    canWrite,
    candidates,
    isNew,
    recent,
    selected,
    selectedKeys,
    setSelectedKeys,
    visibleImportError,
  } = projectImport;
  if (scan === undefined) return null;
  if (scan.isPending && candidates.length === 0) {
    return (
      <SetupCard title={gt`Projects`}>
        <p className="text-sm leading-10 text-muted-foreground">
          <T>
            Looking for projects in your <Var>{importSourcesLabel}</Var> history…
          </T>
        </p>
      </SetupCard>
    );
  }
  const retry = (
    <Button variant="ghost" size="sm" onClick={scan.refresh}>
      <T>Retry</T>
    </Button>
  );
  if (scan.error !== null && candidates.length === 0) {
    return (
      <SetupCard title={gt`Projects`}>
        <div
          role="alert"
          className="flex min-h-10 items-center justify-between gap-3 text-sm text-muted-foreground"
        >
          <span>{gt`Could not check projects. ${{ error: scan.error }}`}</span>
          {retry}
        </div>
      </SetupCard>
    );
  }
  if (candidates.length === 0) {
    return scan.data?.truncated ? (
      <SetupCard title={gt`Projects`}>
        <p className="text-xs leading-10 text-muted-foreground" role="status">
          {m(SCAN_LIMIT_MESSAGE)}
        </p>
      </SetupCard>
    ) : null;
  }

  const allKeys = candidates.map((candidate) => candidate.key);
  // Checking the box picks recent new projects, else any new ones, else everything listed.
  const fresh = candidates.filter(isNew);
  const defaultKeys = (recent.length > 0 ? recent : fresh.length > 0 ? fresh : candidates).map(
    (candidate) => candidate.key,
  );
  const partial =
    selected.length > 0 &&
    selected.length < candidates.length &&
    !(selected.length === defaultKeys.length && defaultKeys.every((key) => selectedKeys.has(key)));
  return (
    <SetupCard title={gt`Projects`}>
      <div className="flex min-h-10 items-center gap-3 py-1">
        <label className="flex min-w-0 flex-1 items-center gap-3">
          <RowIcon>
            <Checkbox
              checked={canWrite && selected.length > 0}
              indeterminate={canWrite && partial}
              disabled={isImporting || !canWrite}
              onCheckedChange={(checked) =>
                setSelectedKeys(new Set(checked ? defaultKeys : []), { optedOut: !checked })
              }
            />
          </RowIcon>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">
              {canWrite && selected.length > 0
                ? gt`${plural(
                    { count: selected.length },
                    {
                      one: part`Import ${{ count: selected.length }} project and its threads`,
                      other: part`Import ${{ count: selected.length }} projects and their threads`,
                    },
                  )}`
                : gt`Import projects and their threads`}
            </span>
            <span className="block text-xs text-muted-foreground">
              <T>
                From your <Var>{importSourcesLabel}</Var> history
              </T>
            </span>
          </span>
        </label>
        {canWrite ? (
          <Button
            variant="ghost-muted"
            size="xs"
            aria-expanded={reviewing}
            onClick={() => setReviewing((open) => !open)}
          >
            {reviewing
              ? gt`Hide`
              : gt`${plural(
                  { count: candidates.length },
                  {
                    one: part`Review all ${{ count: candidates.length }}`,
                    other: part`Review all ${{ count: candidates.length }}`,
                  },
                )}`}
            <ChevronDownIcon className={cn("size-3.5", reviewing && "rotate-180")} />
          </Button>
        ) : null}
      </div>
      {reviewing && canWrite ? (
        // The negative margin lines the list's checkboxes up with the one above it.
        <fieldset className="-mx-1.5 mt-1 min-w-0" disabled={isImporting}>
          <div className="flex items-center justify-between gap-3 px-2 text-xs text-muted-foreground">
            <span role="status">
              {gt`${plural(
                { selected: selected.length },
                {
                  one: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
                  other: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
                },
              )}`}
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="xs"
                disabled={selected.length === candidates.length}
                onClick={() => setSelectedKeys(new Set(allKeys))}
              >
                <T>Select all</T>
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={selected.length === 0}
                onClick={() => setSelectedKeys(new Set(), { optedOut: true })}
              >
                <T>Select none</T>
              </Button>
            </div>
          </div>
          <ScrollArea scrollFade chainVerticalScroll className="mt-1 h-auto max-h-80">
            <div className="space-y-0.5 pr-3">
              <ImportCandidateList
                candidates={candidates}
                selectedKeys={selectedKeys}
                onSelectionChange={setSelectedKeys}
              />
            </div>
          </ScrollArea>
        </fieldset>
      ) : null}
      {scan.data?.truncated ? (
        <p className="pl-8 text-xs text-muted-foreground" role="status">
          {m(SCAN_LIMIT_MESSAGE)}
        </p>
      ) : null}
      {scan.error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 pl-8 text-sm text-muted-foreground"
        >
          <span>{gt`Could not check projects again. ${{ error: scan.error }}`}</span>
          {retry}
        </div>
      ) : null}
      {visibleImportError ? (
        <p className="pt-1 pl-8 text-sm text-destructive">{m(visibleImportError)}</p>
      ) : null}
    </SetupCard>
  );
}

/** Projects and chats from agent history, older chats, and FoxDB for one project. */
export function WorkStep({
  environmentId,
  importOnly,
  agentReady,
  scan,
  scanRequested,
  onScan,
  projectImport,
  isImporting,
  isIndexing,
  setIsIndexing,
  onIndexed,
  indexedProject,
  onAgents,
  ghostty,
}: {
  readonly environmentId: EnvironmentId;
  /** Opened from Settings to import projects, and for nothing else. */
  readonly importOnly: boolean;
  readonly agentReady: boolean;
  readonly scan: ReturnType<typeof useProjectScans>[number] | undefined;
  readonly scanRequested: boolean;
  readonly onScan: () => void;
  readonly projectImport: ReturnType<typeof useProjectImport>;
  readonly isImporting: boolean;
  readonly isIndexing: boolean;
  readonly setIsIndexing: (indexing: boolean) => void;
  readonly onIndexed: (project: ScopedProjectRef) => void;
  readonly indexedProject: string | null;
  readonly onAgents: () => void;
  readonly ghostty: GhosttyLook;
}) {
  const gt = useGT();
  const canRunFoxdb = useAtomValue(projectEnvironment.foxdbIndex.permissionAtom(environmentId));
  const canOpenProject = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  return (
    <>
      {ghostty.look === null ? null : (
        <TerminalLookRow
          look={ghostty.look}
          actionLabel={gt`Use my Ghostty look`}
          disabled={ghostty.isBusy}
          onUse={ghostty.use}
          onUndo={ghostty.undo}
        />
      )}
      {agentReady || importOnly ? (
        <div id={`projects:${environmentId}`} className="not-first:mt-4">
          {scanRequested ? (
            <ProjectsSection
              environmentId={environmentId}
              scan={scan}
              projectImport={projectImport}
              isImporting={isImporting}
              initiallyReviewing={importOnly}
            />
          ) : (
            <FindProjectsSection
              environmentId={environmentId}
              disabled={isImporting}
              onFind={onScan}
            />
          )}
          {importOnly ? null : (
            <MoreChatsRow environmentId={environmentId} disabled={isImporting} />
          )}
        </div>
      ) : (
        <SetupCard title={gt`Projects`}>
          <div className="flex min-h-10 flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1 basis-60 text-sm text-muted-foreground">
              <T>Fox finds your projects in the history of your agents. Set up an agent first.</T>
            </span>
            <Button size="sm" variant="outline" onClick={onAgents}>
              <T>Go to agents</T>
            </Button>
          </div>
        </SetupCard>
      )}
      {importOnly || !canRunFoxdb || !canOpenProject ? null : (
        <SetupCard title="FoxDB">
          {indexedProject === null ? null : (
            <p role="status" className="flex items-center gap-2 pb-3 text-sm font-medium">
              <CheckIcon className="size-4 text-success-foreground" />
              {gt`${{ project: indexedProject }} is indexed.`}
            </p>
          )}
          <FoxdbSetup
            environmentId={environmentId}
            disabled={isImporting}
            indexing={isIndexing}
            setIndexing={setIsIndexing}
            onIndexed={onIndexed}
          />
        </SetupCard>
      )}
    </>
  );
}
