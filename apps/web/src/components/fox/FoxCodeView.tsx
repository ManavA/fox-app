import type { CodeGraphInput } from "@t3tools/contracts/project";
import { useGT } from "gt-react";
import { useState } from "react";

import { useFoxPanelSelection, useFoxPanelStore } from "../../foxPanelStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { filesystemEnvironment } from "../../state/filesystem";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { FoxNotice, FoxProblem, FoxQueryProblem } from "./FoxNotice";
import type { FoxWorkspace } from "./foxWorkspace";
import { FoxWhySection } from "./FoxWhySection";
import { useFoxQuery } from "./useFoxQuery";

/** Symbol search with callers and impact. It opens on the thread's last symbol. */
export function FoxCodeView({ workspace }: { readonly workspace: FoxWorkspace }) {
  const gt = useGT();
  const { threadRef, threadId, project } = workspace;
  const saved = useFoxPanelSelection(threadRef);
  const requestFor = (
    target: string,
    relationship: CodeGraphInput["relation"],
  ): CodeGraphInput => ({
    projectId: project.id,
    ...(threadId === null ? {} : { threadId }),
    symbol: target,
    relation: relationship,
  });
  const [symbol, setSymbol] = useState(saved.symbol);
  const [relation, setRelation] = useState<CodeGraphInput["relation"]>(saved.relation);
  const [request, setRequest] = useState<CodeGraphInput | null>(() =>
    saved.symbol === "" ? null : requestFor(saved.symbol, saved.relation),
  );
  const [insertFailed, setInsertFailed] = useState(false);
  const [previousPages, setPreviousPages] = useState<ReadonlyArray<CodeGraphInput>>([]);
  const query = useFoxQuery(workspace, () =>
    request === null
      ? null
      : filesystemEnvironment.codeGraph({ environmentId: threadRef.environmentId, input: request }),
  );
  const problem = {
    environmentId: threadRef.environmentId,
    projectId: project.id,
    worktreePath: workspace.worktreePath,
    onRetry: query.refresh,
  };

  function search(target: string, relationship: CodeGraphInput["relation"]) {
    setInsertFailed(false);
    useFoxPanelStore.getState().select(threadRef, { symbol: target, relation: relationship });
    if (
      request?.symbol === target &&
      request.relation === relationship &&
      request.cursor === undefined
    ) {
      query.refresh();
      return;
    }
    setPreviousPages([]);
    setRequest(requestFor(target, relationship));
  }

  const result = query.data;
  const locations = result?.status === "ok" ? result.edges : (result?.matches ?? []);
  const nextCursor = result?.nextCursor;
  const previousPage = previousPages.at(-1);

  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const target = symbol.trim();
          if (target) search(target, relation);
        }}
      >
        <label className="flex min-w-32 flex-1 flex-col gap-1.5 text-sm">
          {gt`Symbol`}
          <Input
            value={symbol}
            placeholder={gt`Function, class or method name`}
            onChange={(event) => setSymbol(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          {gt`Relationship`}
          <select
            className="h-8.5 rounded-lg border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:h-7.5"
            value={relation}
            onChange={(event) =>
              setRelation(event.target.value === "impact" ? "impact" : "callers")
            }
          >
            <option value="callers">{gt`Callers`}</option>
            <option value="impact">{gt`Impact`}</option>
          </select>
        </label>
        <Button type="submit" disabled={symbol.trim().length === 0 || query.isPending}>
          {gt`Search`}
        </Button>
      </form>
      {request === null ? (
        <FoxNotice>
          <p>{gt`Callers lists the code that calls a symbol. Impact also follows the callers of those callers.`}</p>
          <p>{gt`The map lists the most used symbols of each module.`}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => useFoxPanelStore.getState().select(threadRef, { view: "map" })}
          >
            {gt`Open the map`}
          </Button>
        </FoxNotice>
      ) : (
        <div className="text-sm">
          {query.isPending ? (
            <p role="status" className="text-muted-foreground">
              {gt`Searching code graph…`}
            </p>
          ) : query.error ? (
            <FoxQueryProblem {...problem} failure={query.failure} error={query.error} />
          ) : result ? (
            <>
              {result.stale && (
                <p role="status" className="mb-3 text-warning-foreground">
                  {gt`The index may be stale.`}
                </p>
              )}
              {(result.incomplete || result.truncated) && (
                <p role="status" className="mb-3 text-muted-foreground">
                  {gt`The graph may be incomplete.`}
                </p>
              )}
              {result.status === "unavailable" && (
                <FoxNotice>
                  <p>{gt`Fox cannot read the code graph now. Wait for indexing to finish, then search again.`}</p>
                </FoxNotice>
              )}
              {(result.status === "missing" ||
                result.status === "too-old" ||
                result.status === "unindexed") && (
                <FoxProblem {...problem} reason={result.status} />
              )}
              {result.status === "ambiguous" && (
                <p role="status" className="mb-2">
                  {gt`Use a qualified name to identify the symbol.`}
                </p>
              )}
              {result.status === "not-found" && (
                <p role="status" className="mb-2">
                  {gt`No matching symbol found.`}
                </p>
              )}
              {result.status === "ok" && result.edges.length === 0 && (
                <p role="status">{gt`No relationships found.`}</p>
              )}
              {locations.length > 0 && (
                <ul className="divide-y divide-border">
                  {locations.map((location) => {
                    const guessed =
                      "evidence" in location && location.evidence === "tree-sitter-guess";
                    const confidence = "confidence" in location ? location.confidence : null;
                    const certain = confidence === "certain" && !guessed;
                    return (
                      <li
                        key={JSON.stringify([
                          location.path,
                          location.line,
                          location.name,
                          confidence,
                        ])}
                      >
                        <button
                          type="button"
                          className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 rounded-md px-2 py-2 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                          onClick={() =>
                            useRightPanelStore
                              .getState()
                              .openFile(workspace.threadRef, location.path, location.line)
                          }
                        >
                          <span className="break-all font-medium">{location.name}</span>
                          {(guessed || confidence !== null) && (
                            <Badge size="sm" variant={certain ? "success" : "warning"}>
                              {guessed
                                ? gt`Guessed (tree-sitter)`
                                : certain
                                  ? gt`Certain`
                                  : gt`Likely`}
                            </Badge>
                          )}
                          <span className="col-span-2 break-all font-mono text-xs text-muted-foreground">
                            {location.path}:{location.line}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : null}
        </div>
      )}
      {!query.isPending &&
        !query.error &&
        result?.status === "ok" &&
        request &&
        (result.target || result.edges.length > 0) && (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={() => {
              const anchors = new Set(
                (result.target ? [result.target, ...result.edges] : result.edges).map(
                  ({ path, line }) => `${path}:${line}`,
                ),
              );
              setInsertFailed(
                !workspace.onInsertText(
                  [result.target?.name ?? request.symbol, ...anchors].join("\n"),
                ),
              );
            }}
          >
            {gt`Insert in composer`}
          </Button>
        )}
      {insertFailed && (
        <p role="alert" className="text-sm text-warning-foreground">
          {gt`The composer is not ready`}
        </p>
      )}
      {!query.isPending && (previousPage !== undefined || nextCursor !== undefined) && (
        <div className="flex justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={previousPage === undefined}
            onClick={() => {
              if (previousPage === undefined) return;
              setInsertFailed(false);
              setRequest(previousPage);
              setPreviousPages(previousPages.slice(0, -1));
            }}
          >
            {gt`Previous page`}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={nextCursor === undefined}
            onClick={() => {
              if (request === null || nextCursor === undefined) return;
              setInsertFailed(false);
              setPreviousPages([...previousPages, request]);
              setRequest({ ...request, cursor: nextCursor });
            }}
          >
            {gt`Next page`}
          </Button>
        </div>
      )}
      {result?.status === "ok" && request ? (
        <FoxWhySection key={request.symbol} workspace={workspace} symbol={request.symbol} />
      ) : null}
    </div>
  );
}
