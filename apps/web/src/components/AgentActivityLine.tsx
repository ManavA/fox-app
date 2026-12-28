import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import type { OrchestrationV2ActivityLine } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { textDirection } from "~/textDirection";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T } from "gt-react";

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
}) {
  const { environmentId, threadId } = props.threadRef;
  const line = useEnvironmentQuerySelector(
    orchestrationEnvironment.v2.activityLines({ environmentId, input: NO_INPUT }),
    (result): OrchestrationV2ActivityLine | null =>
      AsyncResult.getOrElse(result, () => null)?.get(threadId) ?? null,
  );
  const current = line !== null && Date.parse(line.at) >= props.since ? line : null;
  return <AgentActivityText line={current} className={props.className} />;
}

export function AgentActivityText({
  line,
  className,
}: {
  readonly line: Pick<OrchestrationV2ActivityLine, "kind" | "text"> | null;
  readonly className?: string | undefined;
}) {
  const text = line?.kind === "command" ? commandDisplayText(line.text) : line?.text;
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
          {line.kind === "command" ? "$ " : null}
          {text}
        </>
      )}
    </span>
  );
}
