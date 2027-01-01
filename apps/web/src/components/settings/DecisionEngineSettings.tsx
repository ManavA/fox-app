import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  decisionKinds,
  type DecisionAction,
  type DecisionStatus,
  type DecisionTrialScore,
} from "@t3tools/contracts/decisionEngine";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { useState } from "react";

import { decisionEngineEnvironment } from "../../state/decisionEngine";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { bareReason } from "../../lib/bareReason";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SettingsLoadingNotice, SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

interface SettingsProps {
  readonly status: DecisionStatus;
  readonly onAction: (action: DecisionAction) => void;
  readonly pending?: boolean;
  readonly environmentId?: EnvironmentId;
}

export function DecisionEngineSettingsPage({ page }: { page: "models" | "engine" }) {
  const { environment, scope, configPending } = useSettingsScope();
  const gt = useGT();
  return (
    <SettingsPageContainer>
      {environment ? (
        <EnvironmentSettings
          key={environment.environmentId}
          environmentId={environment.environmentId}
          page={page}
        />
      ) : configPending ? (
        <SettingsLoadingNotice />
      ) : (
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt`Reconnect ${{ label: scope.label }} to manage these settings.`
            : gt`Connect a computer to manage these settings.`}
        </p>
      )}
    </SettingsPageContainer>
  );
}

function EnvironmentSettings({
  environmentId,
  page,
}: {
  environmentId: EnvironmentId;
  page: "models" | "engine";
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(decisionEngineEnvironment.status({ environmentId, input: {} }));
  const command = useAtomCommand(decisionEngineEnvironment.action);
  const canWrite = useAtomValue(decisionEngineEnvironment.action.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  if (!query.data) {
    return query.error ? (
      <div className="space-y-2 px-4">
        <p role="alert" className="text-sm">
          {gt`Could not load decision engine settings: ${{ reason: bareReason(query.error) }}.`}
        </p>
        <Button size="sm" variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
      </div>
    ) : (
      <SettingsLoadingNotice />
    );
  }

  const onAction = (input: DecisionAction) => {
    setPending(true);
    void command({ environmentId, input })
      .then(() => query.refresh())
      .finally(() => setPending(false));
  };
  const props = {
    status: { ...query.data, canManage: query.data.canManage && canWrite },
    environmentId,
    onAction,
    pending,
  };
  return page === "models" ? (
    <LocalModelsSettings {...props} />
  ) : (
    <DecisionEngineSettings {...props} />
  );
}

const fitOrder = { fits: 0, tight: 1, "does-not-fit": 2 } as const;
const textModelId = "qwen3.5-4b";

function formatGB(bytes: number) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes / 1e9);
}

/** Memory comes in powers of two, and macOS names it that way: 64 GB, never 68.7. */
function formatMemoryGB(
  bytes: number,
  roundingMode: "halfExpand" | "ceil" | "floor" = "halfExpand",
) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, roundingMode }).format(
    bytes / 1024 ** 3,
  );
}

function TrialError({ status }: { readonly status: DecisionStatus }) {
  const gt = useGT();
  const problem = status.trialStartProblem;
  if (!status.trialError) return null;
  return (
    <p className="text-destructive" role="alert">
      {problem === undefined
        ? status.trialError
        : problem.reason === "low-memory"
          ? gt`Not enough free memory. This model needs ${{ needed: formatMemoryGB(problem.neededBytes, "ceil") }} GB and ${{ free: formatMemoryGB(problem.freeBytes, "floor") }} GB is free.`
          : gt`This local model did not start.`}
    </p>
  );
}

export function LocalModelsSettings({ status, onAction, pending, environmentId }: SettingsProps) {
  const gt = useGT();
  const disabled = pending || !status.canManage;
  const downloadBusy = status.models.some(
    ({ download }) => download.state === "downloading" || download.state === "checking",
  );
  const { chip, diskBytes, memoryBytes, systemMemoryBytes, gpuName, freeMemoryBytes, platform } =
    status.hardware;
  const displayedMemory = systemMemoryBytes ?? memoryBytes;
  const hardware = [
    chip ?? (platform === "apple-silicon" ? gt`Apple silicon` : undefined),
    gpuName,
    freeMemoryBytes == null || memoryBytes === null
      ? undefined
      : gt`${{ free: formatMemoryGB(freeMemoryBytes) }} of ${{ total: formatMemoryGB(memoryBytes) }} GB graphics memory free`,
    displayedMemory === null
      ? undefined
      : gt`${{ memory: formatMemoryGB(displayedMemory) }} GB memory`,
    diskBytes === null ? undefined : gt`${{ free: formatGB(diskBytes) }} GB free`,
  ]
    .filter(Boolean)
    .join(", ");
  const models = status.models
    .filter(({ entry }) => entry.ready)
    .toSorted((a, b) => fitOrder[a.fit.rating] - fitOrder[b.fit.rating]);
  const rows = (items: typeof models) => (
    <ul className="divide-y divide-border/50">
      {items.map((model) => (
        <ModelRow
          key={model.entry.id}
          model={model}
          status={status}
          disabled={disabled}
          downloadBusy={downloadBusy}
          onAction={onAction}
          environmentId={environmentId}
        />
      ))}
    </ul>
  );
  const fits = models.filter(({ fit }) => fit.rating !== "does-not-fit");
  const smallChoices = fits.filter(({ entry }) => entry.id !== textModelId);
  const textModels = fits.filter(({ entry }) => entry.id === textModelId);
  const tooLarge = models.filter(({ fit }) => fit.rating === "does-not-fit");
  const unavailableReason =
    platform === "unsupported" || memoryBytes === null ? tooLarge[0]?.fit.reason : null;

  return (
    <>
      {status.trialRunning || status.trialError ? (
        <div className="px-3 text-sm sm:px-4">
          {status.trialRunning ? <p role="status">{gt`Trial running…`}</p> : null}
          <TrialError status={status} />
        </div>
      ) : null}
      <p className="px-3 text-sm sm:px-4">
        {hardware
          ? gt`This computer: ${{ hardware }}`
          : gt`This computer: hardware details unavailable`}
      </p>
      {unavailableReason ? (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">{unavailableReason}</p>
      ) : null}
      {platform === "apple-silicon" && status.runner === "missing" ? (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">
          {gt`This copy of Fox does not include the local model runner.`}
        </p>
      ) : null}
      {smallChoices.length > 0 ? (
        <SettingsSection id="local-models" title={gt`Small choices`}>
          {rows(smallChoices)}
        </SettingsSection>
      ) : null}
      {textModels.length > 0 ? (
        <SettingsSection title={gt`Titles and commit messages`}>{rows(textModels)}</SettingsSection>
      ) : null}
      {tooLarge.length > 0 ? (
        <FoldedSettingsSection
          id="local-models-larger"
          title={unavailableReason ? gt`Unavailable` : gt`Needs a larger computer`}
        >
          {rows(tooLarge)}
        </FoldedSettingsSection>
      ) : null}
      <ModelRunnerSettings
        key={status.settings.programPath}
        status={status}
        disabled={disabled}
        onAction={onAction}
      />
    </>
  );
}

function ModelRow({
  model,
  status,
  disabled,
  downloadBusy,
  onAction,
  environmentId,
}: {
  model: DecisionStatus["models"][number];
  status: DecisionStatus;
  disabled: boolean;
  downloadBusy: boolean;
  onAction: SettingsProps["onAction"];
  environmentId: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const { entry, fit, download } = model;
  const name = entry.name;
  const size = formatGB(entry.files.reduce((total, file) => total + file.bytes, 0));
  const license = entry.license.toLowerCase() === "apache-2.0" ? "Apache 2.0" : entry.license;
  const installed = download.state === "installed";
  const downloading = download.state === "downloading";
  const checking = download.state === "checking";
  const partial = download.downloadedBytes > 0 && !installed;
  const resumable = download.state === "paused" || (download.state === "failed" && partial);
  const mac = status.hardware.platform === "apple-silicon";
  const runnerBytes = mac ? 0 : (status.runnerDownloadBytes ?? 0);
  const remainingBytes = Math.max(0, download.totalBytes - download.downloadedBytes);
  const textModel = entry.id === textModelId;
  const selected = status.settings.modelId === entry.id;
  const trials = status.trials.filter((trial) => trial.modelId === entry.id);
  const better = trials.some((trial) => trial.enabledByTrial);
  const hasEnabledKind = decisionKinds.some(
    (kind) =>
      status.settings.kinds[kind] === "on" ||
      (status.settings.kinds[kind] === "auto" &&
        trials.some((trial) => trial.kind === kind && trial.enabledByTrial)),
  );
  const active = selected && status.settings.enabled && hasEnabledKind;
  const progress =
    download.totalBytes > 0
      ? Math.min(100, Math.floor((download.downloadedBytes / download.totalBytes) * 100))
      : 0;
  const canTry = fit.compatible && status.runner !== "missing" && !status.trialRunning;
  const tryLabel = mac ? gt`Try on this Mac` : gt`Try on this computer`;
  const send = (action: "download" | "cancel" | "remove" | "try") =>
    onAction({ action, modelId: entry.id });
  const canRemove = !downloading && !checking && (installed || partial);
  const purpose = textModel
    ? gt`Writes chat titles, commit messages, and pull request text on this computer.`
    : gt`Helps spot worker questions, match saved lessons, and prioritize caller checks.`;
  return (
    <li className="space-y-2 px-3 py-3 sm:px-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1">
        <h3 className="self-center text-sm font-medium">{name}</h3>
        <div className="col-span-2 row-start-2 space-y-1 sm:col-span-1">
          <p className="text-sm text-muted-foreground">{purpose}</p>
          <p className="text-xs text-muted-foreground">{gt`${{ size }} GB, ${{ license }}`}</p>
          {runnerBytes > 0 && fit.compatible && !downloading && !checking ? (
            <p className="text-xs text-muted-foreground">
              {gt`${{ size: formatGB(remainingBytes + runnerBytes) }} GB to download, including the runner`}
            </p>
          ) : null}
          {fit.reason &&
          status.hardware.platform !== "unsupported" &&
          status.hardware.memoryBytes !== null ? (
            <p className="text-xs text-muted-foreground">{fit.reason}</p>
          ) : null}
        </div>
        <div className="col-start-2 row-start-1 flex items-center gap-1 sm:row-span-2">
          {downloading ? (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              aria-label={gt`Pause download of ${{ name }}`}
              onClick={() => send("cancel")}
            >
              {gt`Pause`}
            </Button>
          ) : checking ? null : installed && status.runner !== "missing" ? (
            textModel ? (
              <Button
                size="sm"
                variant="outline"
                render={
                  <Link to="/settings/providers" search={environmentId ? { environmentId } : {}} />
                }
              >
                {gt`Agents & accounts`}
              </Button>
            ) : trials.length === 0 && !active ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !canTry}
                aria-label={gt`${{ tryLabel }}: ${{ name }}`}
                onClick={() => send("try")}
              >
                {tryLabel}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || (!active && !canTry)}
                aria-label={active ? gt`Turn off ${{ name }}` : gt`Turn on ${{ name }}`}
                onClick={() =>
                  onAction(
                    active
                      ? { action: "model-off", modelId: entry.id }
                      : selected && hasEnabledKind
                        ? { action: "enabled", enabled: true }
                        : { action: "select", modelId: entry.id, force: !better },
                  )
                }
              >
                {active ? gt`Turn off` : gt`Turn on`}
              </Button>
            )
          ) : installed && mac ? null : (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || !fit.compatible || downloadBusy}
              aria-label={resumable ? gt`Resume download of ${{ name }}` : gt`Download ${{ name }}`}
              onClick={() => send("download")}
            >
              {resumable ? gt`Resume` : gt`Download`}
            </Button>
          )}
          {canRemove ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button size="icon-sm" variant="ghost" aria-label={gt`Actions for ${{ name }}`} />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                {installed && !textModel && trials.length > 0 ? (
                  <MenuItem disabled={disabled || !canTry} onClick={() => send("try")}>
                    {tryLabel}
                  </MenuItem>
                ) : null}
                <MenuItem
                  disabled={disabled || download.inUse}
                  onClick={() => send("remove")}
                >{gt`Remove`}</MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      </div>
      {downloading ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <div
            className="h-1.5 w-28 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label={gt`Downloading ${{ name }}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className="h-full rounded-full bg-primary" style={{ width: `${progress}%` }} />
          </div>
          <span>
            {download.totalBytes > 0
              ? gt`${{ progress }} percent, ${{ done: formatGB(download.downloadedBytes) }} of ${{ total: formatGB(download.totalBytes) }} GB`
              : gt`${{ progress }} percent`}
          </span>
        </div>
      ) : null}
      {checking ? (
        <p className="text-xs text-muted-foreground" role="status">{gt`Checking the file`}</p>
      ) : null}
      {installed && textModel ? (
        <p className="text-xs text-muted-foreground">
          {gt`Choose On this computer under Settings → Agents & accounts for each text job you want it to handle.`}
        </p>
      ) : null}
      {installed && trials.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {better
            ? gt`Better than the rules on this computer`
            : active
              ? gt`Not better, turned on manually`
              : gt`Not better, left off`}
        </p>
      ) : null}
      {download.error ? (
        <p className="text-xs text-destructive" role="alert">
          {download.error}
        </p>
      ) : null}
    </li>
  );
}

function ModelRunnerSettings({
  status,
  disabled,
  onAction,
}: {
  status: DecisionStatus;
  disabled: boolean;
  onAction: SettingsProps["onAction"];
}) {
  const gt = useGT();
  const [path, setPath] = useState(status.settings.programPath ?? "");
  const runnerLabels = {
    missing: gt`The program that runs local models is missing`,
    stopped: gt`Runner stopped`,
    starting: gt`Runner starting`,
    running: gt`Runner running`,
    "low-memory": gt`Runner stopped due to low memory`,
    failed: gt`Runner failed`,
  };
  return (
    <FoldedSettingsSection id="model-runner" title={gt`Advanced`}>
      <form
        className="space-y-2 px-3 py-3 sm:px-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled) onAction({ action: "program", programPath: path.trim() || null });
        }}
      >
        {status.runner === "missing" && status.hardware.platform === "apple-silicon" ? null : (
          <p className="text-xs text-muted-foreground">{runnerLabels[status.runner]}</p>
        )}
        <label
          className="block text-sm"
          htmlFor="decision-runner-path"
        >{gt`Path to llama-server on this computer`}</label>
        <div className="flex items-center gap-2">
          <Input
            id="decision-runner-path"
            disabled={disabled}
            value={path}
            onChange={(event) => setPath(event.currentTarget.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={disabled || path.trim() === (status.settings.programPath ?? "")}
          >{gt`Save`}</Button>
        </div>
      </form>
    </FoldedSettingsSection>
  );
}

export function DecisionEngineSettings({
  status,
  onAction,
  pending,
  environmentId,
}: SettingsProps) {
  const gt = useGT();
  const titles = {
    "worker-question": gt`Worker questions`,
    "lesson-relevance": gt`Lesson relevance`,
    "check-focus": gt`Check focus`,
  };
  const descriptions = {
    "worker-question": gt`A worker that asks something indirectly shows up under Needs you.`,
    "lesson-relevance": gt`A saved lesson that fits a task can be offered to the agent when a chat starts.`,
    "check-focus": gt`Checks for the callers most likely to matter appear first.`,
  };
  const totalCases = (score: DecisionTrialScore) => score.right + score.wrong;
  const scoreDetails = (score: DecisionTrialScore) =>
    gt`${{ wrong: score.wrong }} wrong, ${{ unsure: score.unsure }} unsure, ${{ harmful: score.harmful }} harmful`;
  const modelTime = (score: DecisionTrialScore) =>
    gt`${{ calls: score.modelCalls }} model calls, ${{ median: Math.round(score.medianMs) }} ms median`;
  const disabled = pending || !status.canManage;
  const last = status.trials.reduce<DecisionStatus["trials"][number] | undefined>(
    (latest, trial) => (!latest || latest.at < trial.at ? trial : latest),
    undefined,
  );
  const selectedTrialModelId = status.settings.modelId ?? undefined;
  const selectedTrials =
    selectedTrialModelId === undefined
      ? []
      : status.trials.filter((trial) => trial.modelId === selectedTrialModelId);
  const visibleTrials =
    selectedTrialModelId === undefined
      ? status.trials.filter((trial) => trial.modelId === last?.modelId)
      : selectedTrials;
  return (
    <>
      <SettingsSection id="decision-engine" title={gt`Decision engine`}>
        <div className="flex items-center justify-between gap-2 px-3 py-3 sm:px-4">
          <span className="text-sm">{gt`Use local model decisions`}</span>
          <Switch
            aria-label={gt`Decision engine`}
            disabled={disabled}
            checked={status.settings.enabled}
            onCheckedChange={(enabled) => onAction({ action: "enabled", enabled })}
          />
        </div>
        {status.trialRunning || !last || status.trialError ? (
          <div className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
            {status.trialRunning ? (
              gt`Trial running…`
            ) : !last ? (
              <span className="flex items-center justify-between gap-2">
                {gt`No trials yet.`}
                <Button
                  size="sm"
                  variant="outline"
                  render={
                    <Link
                      to="/settings/local-models"
                      search={(previous) => ({
                        ...previous,
                        ...(environmentId ? { environmentId } : {}),
                      })}
                    />
                  }
                >
                  {gt`Local models`}
                </Button>
              </span>
            ) : null}
            <TrialError status={status} />
          </div>
        ) : null}
      </SettingsSection>
      <SettingsSection id="decision-kinds" title={gt`Decision kinds`}>
        <ul className="divide-y divide-border/50">
          {decisionKinds.map((kind) => {
            const mode = status.settings.kinds[kind];
            const trial = visibleTrials.find((result) => result.kind === kind);
            const selectedTrial = selectedTrials.find((result) => result.kind === kind);
            const checked =
              mode === "on" || (mode === "auto" && selectedTrial?.enabledByTrial === true);
            const model =
              status.models.find(({ entry }) => entry.id === trial?.modelId)?.entry.name ??
              gt`the model`;
            return (
              <li
                className="flex flex-wrap items-start justify-between gap-2 px-3 py-3 sm:px-4"
                key={kind}
              >
                <div className="min-w-0 flex-1 basis-56 text-sm">
                  <h3 className="font-medium">{titles[kind]}</h3>
                  <p className="mt-1 text-xs text-muted-foreground">{descriptions[kind]}</p>
                  {mode === "auto" && selectedTrial ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {checked ? gt`Turned on by the trial` : gt`Left off by the trial`}
                    </p>
                  ) : null}
                  {trial ? (
                    <div className="mt-2 space-y-2 text-xs text-muted-foreground">
                      <p className="text-foreground">
                        {gt`With rules: ${{ right: trial.rules.right + trial.heldOut.rules.right }} of ${{ total: totalCases(trial.rules) + totalCases(trial.heldOut.rules) }}.`}{" "}
                        {gt`With ${{ model }}: ${{ right: trial.model.right + trial.heldOut.model.right }} of ${{ total: totalCases(trial.model) + totalCases(trial.heldOut.model) }}.`}
                      </p>
                      <details>
                        <summary className="cursor-pointer">{gt`Trial details`}</summary>
                        <dl className="mt-2 space-y-2">
                          {[
                            { title: gt`First set`, rules: trial.rules, modelScore: trial.model },
                            {
                              title: gt`Independent set`,
                              rules: trial.heldOut.rules,
                              modelScore: trial.heldOut.model,
                            },
                          ].map(({ title, rules, modelScore }) => (
                            <div key={title}>
                              <dt className="font-medium text-foreground">{title}</dt>
                              <dd>
                                {gt`With rules: ${{ right: rules.right }} of ${{ total: totalCases(rules) }}.`}{" "}
                                {<>({scoreDetails(rules)})</>}
                              </dd>
                              <dd>
                                {gt`With ${{ model }}: ${{ right: modelScore.right }} of ${{ total: totalCases(modelScore) }}.`}{" "}
                                {<>({scoreDetails(modelScore)})</>}
                              </dd>
                              <dd>{modelTime(modelScore)}</dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    </div>
                  ) : null}
                </div>
                <div className="ms-auto flex items-center gap-2">
                  {mode !== "auto" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={gt`Use trial result for ${{ kind: titles[kind] }}`}
                      disabled={disabled}
                      onClick={() => onAction({ action: "kind", kind, mode: "auto" })}
                    >
                      {gt`Use trial result`}
                    </Button>
                  ) : null}
                  <Switch
                    aria-label={titles[kind]}
                    disabled={disabled}
                    checked={checked}
                    onCheckedChange={(enabled) =>
                      onAction({ action: "kind", kind, mode: enabled ? "on" : "off" })
                    }
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </SettingsSection>
      <FoldedSettingsSection id="recent-decisions" title={gt`Recent decisions`}>
        {status.recent.length === 0 ? (
          <p className="px-3 py-3 text-xs text-muted-foreground sm:px-4">{gt`No decisions yet.`}</p>
        ) : (
          <ul className="divide-y divide-border/50">
            {status.recent.map(({ kind, by, confidence, at }, index) => (
              <li
                // oxlint-disable-next-line react/no-array-index-key -- Read-only history can contain identical decisions within one millisecond.
                key={`${at}-${index}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-xs sm:px-4"
              >
                <span>{titles[kind]}</span>
                <span className="text-muted-foreground">
                  {by === "rules"
                    ? gt`Rules were enough`
                    : by === "model"
                      ? gt`Model, ${{ confidence: Math.round(confidence * 100) }} percent sure`
                      : gt`Unsure, left as it was`}
                  {" · "}
                  <RelativeTime timestamp={new Date(at).toISOString()} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </FoldedSettingsSection>
    </>
  );
}
