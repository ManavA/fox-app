import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { CodeGraphInput } from "@t3tools/contracts/project";
import { useGT, useMessages } from "gt-react";
import { WorkflowIcon } from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";

interface CodeGraphPanelProps {
  readonly projectId: ProjectId;
  readonly threadRef: ScopedThreadRef;
  readonly isServerThread: boolean;
  readonly onInsertContext?: ((text: string) => boolean) | undefined;
}

export function CodeGraphPanel(props: CodeGraphPanelProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const symbolInput = useRef<HTMLInputElement>(null);

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        size="icon-sm"
        title={gt`Code graph`}
        aria-label={gt`Code graph`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <WorkflowIcon />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup initialFocus={symbolInput} finalFocus={trigger}>
          <SheetHeader>
            <SheetTitle>{gt`Code graph`}</SheetTitle>
            <SheetDescription>
              {gt`Find callers or trace the impact of changing a symbol.`}
            </SheetDescription>
          </SheetHeader>
          <CodeGraphSearch
            {...props}
            symbolInput={symbolInput}
            onContextInserted={() => setOpen(false)}
            onOpenFile={(path, line) => {
              useRightPanelStore.getState().openFile(props.threadRef, path, line);
              setOpen(false);
            }}
          />
        </SheetPopup>
      </Sheet>
    </>
  );
}

function CodeGraphSearch({
  projectId,
  threadRef,
  isServerThread,
  symbolInput,
  onOpenFile,
  onInsertContext,
  onContextInserted,
}: CodeGraphPanelProps & {
  readonly symbolInput: RefObject<HTMLInputElement | null>;
  readonly onContextInserted: () => void;
  readonly onOpenFile: (path: string, line: number) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [symbol, setSymbol] = useState("");
  const [relation, setRelation] = useState<CodeGraphInput["relation"]>("callers");
  const [request, setRequest] = useState<CodeGraphInput | null>(null);
  const [insertFailed, setInsertFailed] = useState(false);
  const [previousPages, setPreviousPages] = useState<ReadonlyArray<CodeGraphInput>>([]);
  const query = useEnvironmentQuery(
    request === null
      ? null
      : filesystemEnvironment.codeGraph({ environmentId: threadRef.environmentId, input: request }),
    messages,
  );

  function search(target: string, relationship: CodeGraphInput["relation"]) {
    setInsertFailed(false);
    if (
      request?.symbol === target &&
      request.relation === relationship &&
      request.cursor === undefined
    ) {
      query.refresh();
      return;
    }
    setPreviousPages([]);
    setRequest({
      projectId,
      ...(isServerThread ? { threadId: threadRef.threadId } : {}),
      symbol: target,
      relation: relationship,
    });
  }

  const result = query.data;
  const locations = result?.status === "ok" ? result.edges : (result?.matches ?? []);
  const nextCursor = result?.nextCursor;
  const previousPage = previousPages.at(-1);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 px-6 pb-6">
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
            ref={symbolInput}
            value={symbol}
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
      {request && (
        <div className="min-h-0 flex-1 overflow-y-auto text-sm">
          {query.isPending ? (
            <p role="status" className="text-muted-foreground">
              {gt`Searching code graph…`}
            </p>
          ) : query.error ? (
            <p role="alert" className="text-destructive-foreground">
              {query.error}
            </p>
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
                <p role="status">{gt`Fox is unavailable on this environment.`}</p>
              )}
              {result.status === "too-old" && (
                <p role="status">{gt`Update fox to a version that supports read-only diagnostics.`}</p>
              )}
              {result.status === "unindexed" && (
                <p role="status">{gt`This workspace needs its own Fox index.`}</p>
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
                          onClick={() => onOpenFile(location.path, location.line)}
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
        onInsertContext &&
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
              if (onInsertContext([result.target?.name ?? request.symbol, ...anchors].join("\n"))) {
                onContextInserted();
              } else {
                setInsertFailed(true);
              }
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
    </div>
  );
}
