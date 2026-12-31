import { WORKSPACE_PREPARATION_INPUT } from "@t3tools/client-runtime/state/turn-item-presentation";
import {
  commandDisplayText,
  compoundCommandPreview,
} from "@t3tools/client-runtime/work-log/command-label";
import type { OrchestrationV2ActivityLine } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { textDirection } from "~/textDirection";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useMessages } from "gt-react";
import { msg } from "gt-react";
import { resolveWorkEntryToolPresentation } from "@t3tools/client-runtime/work-log/presentation";
import { activityStepWords } from "@t3tools/client-runtime/work-log/step-words";
import { dynamicToolTitle } from "@t3tools/shared/toolActivityCopy";

import { cn } from "../lib/utils";
import { orchestrationEnvironment } from "../state/orchestration";
import { useEnvironmentQuerySelector } from "../state/query";
import { serverEnvironment } from "../state/server";

const activityLinesSupportedAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .activityLines === true,
  ).pipe(Atom.withLabel(`web-activity-lines-supported:${environmentId}`)),
);

export function useActivityLinesSupported(environmentId: EnvironmentId): boolean {
  return useAtomValue(activityLinesSupportedAtomFamily(environmentId));
}

const NO_INPUT = {};

/**
 * The newest real line of a working agent. Mount it only when `useActivityLinesSupported` holds.
 * It redraws alone, so a busy agent does not redraw its whole row.
 */
export function AgentActivityLine(props: {
  readonly threadRef: ScopedThreadRef;
  /** When the present turn began. Earlier lines are out of date. */
  readonly since: number;
  readonly className?: string;
  readonly condensed?: boolean;
}) {
  const line = useAgentActivity(props.threadRef, props.since);
  return <AgentActivityText line={line} className={props.className} condensed={props.condensed} />;
}

export function useAgentActivity(threadRef: ScopedThreadRef | null, since: number) {
  const line = useEnvironmentQuerySelector(
    threadRef === null
      ? null
      : orchestrationEnvironment.v2.activityLines({
          environmentId: threadRef.environmentId,
          input: NO_INPUT,
        }),
    (result): OrchestrationV2ActivityLine | null =>
      threadRef === null
        ? null
        : (AsyncResult.getOrElse(result, () => null)?.get(threadRef.threadId) ?? null),
  );
  return line !== null && Date.parse(line.at) >= since ? line : null;
}

type Activity = Pick<OrchestrationV2ActivityLine, "kind" | "text" | "output" | "step">;
export function agentActivityText(line: Activity, m: ReturnType<typeof useMessages>): string {
  if (line.kind === "command") {
    if (line.text === WORKSPACE_PREPARATION_INPUT) return m(msg("Preparing the workspace"));
    return `$ ${commandDisplayText(line.text)}${line.output ? ` · ${line.output}` : ""}`;
  }
  if (line.kind === "tool") {
    const words = line.step && activityStepWords(line.step, m);
    if (words !== undefined) return words;
    const label =
      resolveWorkEntryToolPresentation(
        {
          label: line.text,
          toolTitle: line.text,
          toolLifecycleStatus: "inProgress",
        },
        "inProgress",
        m,
      )?.displayName ??
      dynamicToolTitle(line.text, undefined, undefined, m) ??
      line.text;
    return line.step?.kind === "about" && line.step.text ? `${label} · ${line.step.text}` : label;
  }
  return line.text;
}

/** A line that also says what happens to a file, for a place without a mark of its own. */
export function liveLineText(line: Activity, m: ReturnType<typeof useMessages>): string {
  return line.kind === "edit"
    ? m(msg`Editing ${{ file: line.text.split(/[\\/]/u).at(-1) ?? line.text }}`)
    : agentActivityText(line, m);
}

export function shortAgentActivityText(line: Activity, m: ReturnType<typeof useMessages>): string {
  if (line.kind === "thinking") return m(msg("Thinking"));
  if (line.kind === "output") return m(msg("Running command"));
  if (line.text === WORKSPACE_PREPARATION_INPUT) return m(msg("Preparing the workspace"));
  if (line.step !== undefined) return agentActivityText(line, m);
  const compound = line.kind === "command" ? compoundCommandPreview(line.text) : null;
  if (compound !== null) return compound;
  const text = line.kind === "command" ? commandDisplayText(line.text) : agentActivityText(line, m);
  return text.trim().split(/\s+/u, 3).join(" ");
}

export function AgentActivityText({
  line,
  className,
  condensed,
}: {
  readonly line: Activity | null;
  readonly className?: string | undefined;
  readonly condensed?: boolean | undefined;
}) {
  const m = useMessages();
  if (condensed && line === null) return null;
  const text =
    line === null
      ? undefined
      : condensed
        ? shortAgentActivityText(line, m)
        : agentActivityText(line, m);
  return (
    <span
      data-testid="agent-activity-line"
      dir={text === undefined ? undefined : textDirection(text)}
      className={cn("truncate font-mono text-xs text-secondary-label", className)}
    >
      {line === null ? (
        <T>No output yet</T>
      ) : (
        <>
          {line.kind === "output" && !condensed ? (
            <>
              <T>Running command</T> ·{" "}
            </>
          ) : null}
          {text}
        </>
      )}
    </span>
  );
}
