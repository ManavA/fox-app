import type { AgentSessionPeriodDays } from "@t3tools/contracts/agentSessions";
import { CommandId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { closeImport } from "../../importDialogStore";
import { newProjectId } from "../../lib/utils";
import {
  onboardingProjectKey,
  resolveOnboardingProjectId,
} from "../../onboarding/projectImport.logic";
import { agentSessionPeriodImport, agentSessionScan } from "../../state/agentSessions";
import { readProjects } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { DialogFooter, DialogPanel } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  type ImportCandidate,
  ImportCandidateList,
  useImportSourcesLabel,
} from "./ImportCandidateList";
import {
  commandValue,
  ImportOutcomeText,
  ImportProgressBar,
  ImportSpaceNote,
  isAbortError,
  isDiskFullError,
  UnreadHomesNote,
  useImportErrorText,
} from "./importParts";

const PERIODS: ReadonlyArray<{
  readonly value: string;
  readonly days: AgentSessionPeriodDays;
  readonly label: string;
}> = [
  { value: "30", days: 30, label: msg("30 days") },
  { value: "90", days: 90, label: msg("90 days") },
  { value: "365", days: 365, label: msg("1 year") },
  { value: "all", days: null, label: msg("Everything") },
];

interface Run {
  readonly projectTitle: string;
  readonly projectIndex: number;
  readonly projectCount: number;
  readonly done: number;
  readonly total: number;
}

interface Outcome {
  readonly importedCount: number;
  readonly continuedCount: number;
  readonly skippedCount: number;
  readonly failedProjects: ReadonlyArray<string>;
  readonly error: string | null;
  readonly stopped: boolean;
}

export function ComputerImport({
  environmentId,
  onBack,
  onBusyChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly onBack: () => void;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const importErrorText = useImportErrorText();
  const [period, setPeriod] = useState(PERIODS[0]!);
  const [includeArchived, setIncludeArchived] = useState(false);
  const {
    count: sourceCount,
    label: sourcesLabel,
    hasCodex,
  } = useImportSourcesLabel(environmentId);
  const scan = useEnvironmentQuery(
    sourceCount === 0
      ? null
      : agentSessionScan({ environmentId, input: { days: period.days, includeArchived } }),
  );
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const importPeriod = useAtomCommand(agentSessionPeriodImport, { reportFailure: false });
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set());
  const [run, setRun] = useState<Run | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the running import when the dialog unmounts
  useEffect(() => () => controllerRef.current?.abort(), []);

  const candidates = (scan.data?.candidates ?? []).map((candidate): ImportCandidate => ({
    ...candidate,
    environmentId,
    key: onboardingProjectKey(environmentId, candidate.path),
  }));
  const selected = candidates.filter(({ key }) => selectedKeys.has(key));

  const importProject = async (
    candidate: ImportCandidate,
    signal: AbortSignal,
    onProgress: Parameters<typeof importPeriod>[0]["onValue"],
  ) => {
    let projectId = resolveOnboardingProjectId(readProjects(), environmentId, candidate);
    if (projectId === null) {
      projectId = newProjectId();
      commandValue(
        await createProject({
          environmentId,
          input: {
            projectId,
            commandId: CommandId.make(`import:project:create:${projectId}`),
            title: candidate.title,
            workspaceRoot: candidate.path,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        }),
      );
    }
    signal.throwIfAborted();
    commandValue(
      await importPeriod(
        {
          environmentId,
          input: {
            projectId,
            expectedWorkspaceRoot: candidate.path,
            days: period.days,
            includeArchived,
          },
          onValue: onProgress,
        },
        { signal },
      ),
    );
  };

  const start = async () => {
    const controller = new AbortController();
    controllerRef.current = controller;
    onBusyChange(true);
    let importedCount = 0;
    let continuedCount = 0;
    let skippedCount = 0;
    let error: string | null = null;
    let isDiskFull = false;
    const failedProjects: Array<string> = [];
    for (const [projectIndex, candidate] of selected.entries()) {
      if (controller.signal.aborted || isDiskFull) break;
      const base = {
        projectTitle: candidate.title,
        projectIndex,
        projectCount: selected.length,
      };
      let project = { importedCount: 0, continuedCount: 0, skippedCount: 0 };
      setRun({ ...base, done: 0, total: 0 });
      try {
        await importProject(candidate, controller.signal, (progress) => {
          project = progress;
          setRun({ ...base, done: progress.done, total: progress.total });
        });
      } catch (cause) {
        if (!isAbortError(cause)) {
          failedProjects.push(candidate.title);
          error = importErrorText(cause) ?? error;
          isDiskFull = isDiskFullError(cause);
        }
      }
      importedCount += project.importedCount;
      continuedCount += project.continuedCount;
      skippedCount += project.skippedCount;
    }
    controllerRef.current = null;
    setRun(null);
    setOutcome({
      importedCount,
      continuedCount,
      skippedCount,
      failedProjects,
      error,
      stopped: controller.signal.aborted,
    });
    onBusyChange(false);
  };

  if (run !== null) {
    const inProject = run.total === 0 ? 0 : run.done / run.total;
    return (
      <>
        <DialogPanel>
          <div role="status" className="space-y-1">
            <p className="text-sm font-medium" dir="auto">
              {run.projectTitle}
            </p>
            <p className="text-xs text-muted-foreground tabular-nums">
              {run.projectCount > 1
                ? gt`Project ${{ index: run.projectIndex + 1 }} of ${{ count: run.projectCount }}, chat ${{ done: run.done }} of ${{ total: run.total }}`
                : gt`Chat ${{ done: run.done }} of ${{ total: run.total }}`}
            </p>
          </div>
          <ImportProgressBar
            label={gt`Import progress`}
            value={(run.projectIndex + inProject) / run.projectCount}
          />
          <p className="text-xs text-muted-foreground">
            <T>You can stop at any time. Chats already imported stay in Fox.</T>
          </p>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => controllerRef.current?.abort()}>
            <T context="button, stops the import">Stop</T>
          </Button>
        </DialogFooter>
      </>
    );
  }

  if (outcome !== null) {
    return (
      <>
        <DialogPanel>
          <ImportOutcomeText {...outcome} />
          {outcome.failedProjects.length > 0 ? (
            <Alert variant="error">
              {gt`Could not import ${{ projects: outcome.failedProjects.join(", ") }}. ${{ error: outcome.error ?? "" }}`}
            </Alert>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOutcome(null)}>
            <T>Import more</T>
          </Button>
          <Button onClick={closeImport}>
            <T context="button, closes the dialog">Done</T>
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogPanel>
        {sourceCount === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>Turn on Codex or Claude Code in Settings → Agents & accounts to import from it.</T>
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="text-sm">
                <T>How far back</T>
              </span>
              <ToggleGroup
                aria-label={gt`How far back to import`}
                value={[period.value]}
                onValueChange={([value]) => {
                  const next = PERIODS.find((candidate) => candidate.value === value);
                  if (next) setPeriod(next);
                }}
              >
                {PERIODS.map(({ value, label }) => (
                  <Toggle key={value} value={value}>
                    {m(label)}
                  </Toggle>
                ))}
              </ToggleGroup>
            </div>
            {hasCodex ? (
              <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm">
                <Checkbox
                  checked={includeArchived}
                  onCheckedChange={(checked) => setIncludeArchived(checked === true)}
                />
                <T>Include chats archived in Codex</T>
              </label>
            ) : null}
            {scan.error !== null ? (
              <Alert variant="error">{gt`Could not look for chats. ${{ error: scan.error }}`}</Alert>
            ) : scan.data === null ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner className="size-4" />
                {gt`Looking through your ${{ agents: sourcesLabel }} chats. With years of history this can take a few minutes.`}
              </p>
            ) : candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>No chats found. Try going further back.</T>
              </p>
            ) : (
              <fieldset className="min-w-0 space-y-1">
                <legend className="sr-only">
                  <T>Projects to import</T>
                </legend>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-muted-foreground">
                    <T>Pick the projects whose chats you want.</T>
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      setSelectedKeys(
                        new Set(
                          selected.length === candidates.length
                            ? []
                            : candidates.map(({ key }) => key),
                        ),
                      )
                    }
                  >
                    {selected.length === candidates.length ? gt`Select none` : gt`Select all`}
                  </Button>
                </div>
                <ImportCandidateList
                  candidates={candidates}
                  selectedKeys={selectedKeys}
                  onSelectionChange={setSelectedKeys}
                />
              </fieldset>
            )}
            <ImportSpaceNote
              neededBytes={selected.reduce(
                (sum, { estimatedBytes }) => sum + (estimatedBytes ?? 0),
                0,
              )}
              freeBytes={scan.data?.freeBytes}
            />
            {scan.data?.truncated ? (
              <p role="status" className="text-xs text-muted-foreground">
                <T>There was too much to look through, so some chats may be missing.</T>
              </p>
            ) : null}
            <UnreadHomesNote homes={scan.data?.unreadHomes} />
          </>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}>
          <T context="button, returns to the previous step">Back</T>
        </Button>
        <Button disabled={selected.length === 0} onClick={() => void start()}>
          {selected.length === 0
            ? gt({ context: "button, starts the import" })`Import`
            : gt`${plural(
                { count: selected.length },
                {
                  one: part`Import ${{ count: selected.length }} project`,
                  other: part`Import ${{ count: selected.length }} projects`,
                },
              )}`}
        </Button>
      </DialogFooter>
    </>
  );
}
