import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  RunStepCheck,
  RunStepList,
  RunStepSearch,
  RunStepsTarget,
} from "@t3tools/contracts/runSteps";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "../../../state/orchestration";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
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
import { Input } from "../../ui/input";
import { Spinner } from "../../ui/spinner";

export function StepSearchDialog({
  environmentId,
  target,
  list,
  onShowStep,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: RunStepsTarget;
  readonly list: RunStepList;
  readonly onShowStep: (number: number) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { data: search } = useEnvironmentQuery(
    orchestrationEnvironment.runSteps.search({ environmentId, input: target }),
  );
  const start = useAtomCommand(orchestrationEnvironment.runSteps.searchStart, {
    reportFailure: false,
  });
  const stop = useAtomCommand(orchestrationEnvironment.runSteps.searchStop);
  const permitted = useAtomValue(
    orchestrationEnvironment.runSteps.searchStart.permissionAtom(environmentId),
  );
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const command = typed ?? search?.command ?? "";
  const running = search?.state === "preparing" || search?.state === "running";
  const ready = permitted && !running && command.trim() !== "";

  const run = async () => {
    if (!ready) return;
    setError(null);
    const result = await start({ environmentId, input: { ...target, command: command.trim() } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`The search could not be started.`,
      );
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
          <DialogTitle>{gt`Find the step that broke it`}</DialogTitle>
          <DialogDescription>
            {gt`Runs on copies of the saved files. Your own files stay as they are.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <Input
              autoFocus
              value={command}
              disabled={running}
              spellCheck={false}
              font="mono"
              aria-label={gt`Command that fails when it is broken`}
              placeholder={gt`Command that fails when it is broken`}
              onChange={(event) => setTyped(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void run();
              }}
            />
            {permitted ? null : (
              <p className="text-sm text-muted-foreground">
                {gt`This device may not run commands here.`}
              </p>
            )}
            {error === null ? null : (
              <p role="alert" className="text-sm text-destructive-foreground">
                {error}
              </p>
            )}
            {search === null ? null : <SearchProgress search={search} list={list} />}
          </div>
        </DialogPanel>
        <DialogFooter>
          {running ? (
            <Button
              variant="ghost"
              onClick={() => void stop({ environmentId, input: target })}
            >{gt`Stop`}</Button>
          ) : null}
          {search?.badStep !== undefined && !running ? (
            <Button variant="ghost" onClick={() => onShowStep(search.badStep!)}>
              {gt`Go to step ${{ number: search.badStep }}`}
            </Button>
          ) : null}
          <Button disabled={!ready} onClick={() => void run()}>
            {gt`Find`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function SearchProgress({
  search,
  list,
}: {
  readonly search: RunStepSearch;
  readonly list: RunStepList;
}) {
  const gt = useGT();
  const nameOf = (number: number) =>
    number === 0
      ? gt`Start of the turn`
      : gt`Step ${{ number }}: ${{
          label: list.steps.find((step) => step.number === number)?.label ?? "",
        }}`;
  const outcome = {
    preparing: gt`Getting the files ready`,
    running: gt`Checking ${{ count: search.candidates }} saved states`,
    found: gt`First fails at ${{ step: nameOf(search.badStep ?? 0) }}`,
    passes_at_end: gt`The command passes at the end of this turn.`,
    fails_at_start: gt`The command already failed when this turn began.`,
    unclear:
      search.badStep === undefined
        ? gt`The command could not be checked at the ends of this turn.`
        : gt`It broke after step ${{ good: search.goodStep ?? 0 }} and by step ${{ bad: search.badStep }}. The steps between could not be checked.`,
    stopped: gt`Stopped`,
    error: search.message ?? gt`The search failed.`,
  }[search.state];
  const busy = search.state === "preparing" || search.state === "running";
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p role="status" className={cn("flex items-center gap-2", !busy && "font-medium")}>
        {busy ? <Spinner className="size-4" /> : null}
        <span className="min-w-0 wrap-anywhere">{outcome}</span>
      </p>
      {search.message !== undefined && search.state !== "error" ? (
        <p className="text-muted-foreground">{search.message}</p>
      ) : null}
      <ul className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
        {search.checks.map((check) => (
          <CheckRow key={check.step} check={check} name={nameOf(check.step)} />
        ))}
      </ul>
    </div>
  );
}

function CheckRow({ check, name }: { readonly check: RunStepCheck; readonly name: string }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const result = {
    running: gt`running`,
    passed: gt`passed`,
    failed: gt`failed`,
    skipped: gt`not checked`,
  }[check.result];
  const line = (
    <>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span
        className={cn(
          "shrink-0 tabular-nums",
          check.result === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
        )}
      >
        {check.result === "running"
          ? result
          : `${result} · ${(check.durationMs / 1000).toFixed(1)} s`}
      </span>
    </>
  );
  if (check.output.trim() === "") return <li className="flex gap-2 py-1">{line}</li>;
  return (
    <li>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="flex cursor-pointer gap-2 py-1">{line}</summary>
        {open ? (
          <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap wrap-anywhere">
            {check.output}
          </pre>
        ) : null}
      </details>
    </li>
  );
}
