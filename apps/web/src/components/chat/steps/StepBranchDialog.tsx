import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { filesStep, permanentAfter } from "@t3tools/client-runtime/run-steps";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RunStep, RunStepList, RunStepsTarget } from "@t3tools/contracts/runSteps";
import { pickModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { newThreadId } from "~/lib/utils";
import { useEnvironmentSettings } from "../../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../../modelSelection";
import { providerInstanceEntriesFor } from "../../../providerInstances";
import { useThreadShell, waitForThreadShell } from "../../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../../state/environments";
import { orchestrationEnvironment } from "../../../state/orchestration";
import { EMPTY_SERVER_PROVIDERS } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Label } from "../../ui/label";
import { Textarea } from "../../ui/textarea";
import { ProviderModelPicker } from "../ProviderModelPicker";
import { closeSteps } from "./stepsStore";

export function StepBranchDialog({
  threadRef,
  target,
  list,
  step,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly target: RunStepsTarget;
  readonly list: RunStepList;
  readonly step: RunStep;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = threadRef;
  const navigate = useNavigate();
  const thread = useThreadShell(threadRef);
  const branch = useAtomCommand(orchestrationEnvironment.runSteps.branch, { reportFailure: false });
  const permitted = useAtomValue(
    orchestrationEnvironment.runSteps.branch.permissionAtom(environmentId),
  );
  const fieldId = useId();
  const [text, setText] = useState("");
  const [first, setFirst] = useState<ModelSelection | null>(null);
  const [second, setSecond] = useState<ModelSelection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A repeated try asks for the same chat, so a lost answer does not make two.
  const [newId] = useState<ThreadId>(newThreadId);
  const current = first ?? thread?.modelSelection ?? null;
  const shown = filesStep(list, step);
  const permanent = permanentAfter(list, step);
  const same =
    second !== null &&
    current !== null &&
    second.instanceId === current.instanceId &&
    second.model === current.model;
  const ready = permitted && text.trim() !== "" && shown !== null && !same && !busy;

  const start = async () => {
    if (!ready || current === null) return;
    setBusy(true);
    setError(null);
    const agent = ({ instanceId, model }: ModelSelection) => ({ instanceId, model });
    const result = await branch({
      environmentId,
      input: {
        ...target,
        itemId: step.itemId,
        newThreadId: newId,
        instructions: text.trim(),
        modelSelection: current,
        ...(second === null ? {} : { race: [agent(current), agent(second)] }),
      },
    });
    if (result._tag === "Failure") {
      setBusy(false);
      if (!isAtomCommandInterrupted(result))
        setError(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
            gt`The new chat could not be started.`,
        );
      return;
    }
    const newRef = scopeThreadRef(environmentId, result.value.threadId);
    const arrived = await waitForThreadShell(newRef);
    setBusy(false);
    if (!arrived) {
      setError(gt`The new chat has started. It will show in the sidebar.`);
      return;
    }
    closeSteps();
    await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(newRef) });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Start again from step ${{ number: step.number }}`}</DialogTitle>
          <DialogDescription>
            {gt`A new chat in its own folder copy. The agent gets a short summary of the work up to here.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor={fieldId}>{gt`What to do differently`}</Label>
              <Textarea
                id={fieldId}
                autoFocus
                rows={4}
                value={text}
                onChange={(event) => setText(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                  event.preventDefault();
                  void start();
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {current === null ? null : (
                <AgentPicker threadRef={threadRef} selection={current} onChange={setFirst} />
              )}
              {second === null ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={current === null}
                  onClick={() => setSecond(current)}
                >
                  {gt`Race a second agent`}
                </Button>
              ) : (
                <>
                  <AgentPicker threadRef={threadRef} selection={second} onChange={setSecond} />
                  <Button size="sm" variant="ghost" onClick={() => setSecond(null)}>
                    {gt`Remove`}
                  </Button>
                </>
              )}
            </div>
            {same ? (
              <p className="text-sm text-muted-foreground">{gt`Choose a different second agent.`}</p>
            ) : null}
            {shown === null ? (
              <p role="alert" className="text-sm text-destructive-foreground">
                {gt`No files were saved up to this step.`}
              </p>
            ) : shown !== step.number && step.files !== "same" ? (
              <p className="text-sm text-muted-foreground">
                {shown === 0
                  ? gt`Uses the files from the start of the turn. This step has none of its own.`
                  : gt`Uses the files of step ${{ shown }}. This step has none of its own.`}
              </p>
            ) : null}
            {permanent.length === 0 ? null : (
              <p className="text-sm text-muted-foreground">
                {gt`Not taken back: ${{
                  steps: permanent
                    .slice(0, 3)
                    .map((entry) => `${entry.number} ${entry.label}`)
                    .join(", "),
                }}`}
              </p>
            )}
            {error === null ? null : (
              <p role="alert" className="text-sm text-destructive-foreground">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{gt`Cancel`}</Button>
          <Button disabled={!ready} aria-busy={busy} onClick={() => void start()}>
            {second === null ? gt`Start` : gt`Start race`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AgentPicker({
  threadRef,
  selection,
  onChange,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly selection: ModelSelection;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const settings = useEnvironmentSettings(threadRef.environmentId);
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt().get(threadRef.environmentId) ??
    EMPTY_SERVER_PROVIDERS;
  return (
    <ProviderModelPicker
      environmentId={threadRef.environmentId}
      activeInstanceId={selection.instanceId}
      model={selection.model}
      lockedProvider={null}
      instanceEntries={providerInstanceEntriesFor(providers, settings, null)}
      modelOptionsByInstance={getCustomModelOptionsByInstance(
        settings,
        providers,
        selection.instanceId,
        selection.model,
      )}
      onInstanceModelChange={(instanceId, model) =>
        onChange(pickModelSelection(selection, instanceId, model))
      }
    />
  );
}
