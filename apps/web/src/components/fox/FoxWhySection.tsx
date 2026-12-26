import type { FoxWhyEvent } from "@t3tools/client-runtime/state/fox";
import { msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { filesystemEnvironment } from "../../state/filesystem";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { FoxNotice, FoxQueryProblem } from "./FoxNotice";
import { FoxSection } from "./FoxSection";
import { foxTarget, type FoxWorkspace } from "./foxWorkspace";
import { useFoxQuery } from "./useFoxQuery";

const KINDS = {
  commit: msg({ context: "Git commit" })`Commit`,
  session: msg({ context: "past agent session" })`Session`,
  decision: msg({ context: "recorded decision" })`Decision`,
  handoff: msg({ context: "message between agents" })`Handoff`,
  note: msg({ context: "saved note about the code" })`Note`,
  doc: msg({ context: "documentation page" })`Doc`,
} as const satisfies Record<FoxWhyEvent["kind"], unknown>;

export function FoxWhySection({
  workspace,
  symbol,
}: {
  readonly workspace: FoxWorkspace;
  readonly symbol: string;
}) {
  const gt = useGT();
  const [cursors, setCursors] = useState<ReadonlyArray<number | null>>([null]);
  return (
    <FoxSection title={gt`Why it looks like this`}>
      <ol className="flex w-full flex-col gap-3 border-s border-border ps-3">
        {cursors.map((cursor, index) => (
          <WhyPage
            key={cursor ?? "newest"}
            workspace={workspace}
            symbol={symbol}
            cursor={cursor}
            onOlder={
              index === cursors.length - 1
                ? (next) => setCursors((shown) => [...shown, next])
                : undefined
            }
          />
        ))}
      </ol>
    </FoxSection>
  );
}

function WhyPage({
  workspace,
  symbol,
  cursor,
  onOlder,
}: {
  readonly workspace: FoxWorkspace;
  readonly symbol: string;
  readonly cursor: number | null;
  readonly onOlder: ((cursor: number) => void) | undefined;
}) {
  const gt = useGT();
  const query = useFoxQuery(workspace, (fresh) => {
    const { environmentId, input } = foxTarget(workspace, fresh);
    return filesystemEnvironment.foxWhy({
      environmentId,
      input: { ...input, target: symbol, ...(cursor === null ? {} : { cursor }) },
    });
  });
  if (query.error !== null) {
    return (
      <li>
        <FoxQueryProblem
          environmentId={workspace.threadRef.environmentId}
          projectId={workspace.project.id}
          worktreePath={workspace.worktreePath}
          failure={query.failure}
          error={query.error}
          onRetry={query.refresh}
        />
      </li>
    );
  }
  if (query.data === null) {
    return (
      <li>
        <FoxNotice>
          <p>{gt`Reading its history…`}</p>
        </FoxNotice>
      </li>
    );
  }
  const { events, nextCursor } = query.data;
  return (
    <>
      {events.length === 0 && cursor === null ? (
        <li>{gt`Fox found no commit, session or note about it.`}</li>
      ) : null}
      {events.map((event) => (
        <WhyEvent key={`${event.kind} ${event.id} ${event.title}`} event={event} />
      ))}
      {nextCursor !== null && onOlder ? (
        <li>
          <Button type="button" size="xs" variant="outline" onClick={() => onOlder(nextCursor)}>
            {gt`Show older`}
          </Button>
        </li>
      ) : null}
    </>
  );
}

function WhyEvent({ event }: { readonly event: FoxWhyEvent }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <li className="flex flex-col items-start gap-0.5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <Badge size="sm" variant="outline">
          {m(KINDS[event.kind])}
        </Badge>
        {event.at === null ? null : <time dateTime={event.at}>{event.at.slice(0, 10)}</time>}
        <span className="font-mono break-all">
          {event.kind === "commit" ? event.id.slice(0, 10) : event.id}
        </span>
        {event.match === "file" ? <span>{gt`About the file, not the symbol`}</span> : null}
      </div>
      <p dir="auto" className="text-foreground wrap-anywhere">
        {event.title}
      </p>
      {event.detail === null || event.detail === event.title ? null : (
        <p dir="auto" className="text-xs whitespace-pre-wrap wrap-anywhere">
          {event.detail}
        </p>
      )}
      {event.session === null ? null : (
        <p className="text-xs wrap-anywhere">
          {gt`Likely session: ${{ title: event.session.title }} (${{ agent: event.session.harness }})`}
        </p>
      )}
    </li>
  );
}
