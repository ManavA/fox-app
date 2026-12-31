import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FoxEntry, FoxReadInput } from "@t3tools/contracts/fox";
import { msg, T, useGT, useMessages } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { foxRead } from "../../state/fox";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { FoxQueryProblem } from "./FoxNotice";
import { FoxRefreshButton } from "./FoxRefreshButton";
import { useFoxQuery } from "./useFoxQuery";

const HANDOFF_KINDS = [
  ["", msg("All kinds")],
  ["packet", msg("Packets")],
  ["handoff", msg("Handoffs")],
  ["request", msg("Requests")],
  ["report", msg("Reports")],
  ["claim", msg("Claims")],
  ["decision", msg("Decisions")],
  ["question", msg("Questions")],
] as const;

export interface FoxMemoryPlace {
  readonly view: FoxReadInput["view"];
  /** One entry instead of the list. */
  readonly reference: string | null;
}

interface FoxMemoryViewProps {
  /** Notes have a page of their own; beside a chat only the handoffs show. */
  readonly onlyHandoffs?: boolean;
  readonly project: ScopedProjectRef;
  readonly place: FoxMemoryPlace;
  readonly onOpen: (place: FoxMemoryPlace) => void;
  /** The thread whose turns refresh the list; null in Settings. */
  readonly threadRef: ScopedThreadRef | null;
  readonly visible: boolean;
}

export function FoxMemoryView(props: FoxMemoryViewProps) {
  const gt = useGT();
  const { view, reference } = props.place;
  return (
    <div className="flex flex-col gap-4">
      {props.onlyHandoffs ? null : (
        <ToggleGroup
          aria-label={gt`Fox project views`}
          value={[view]}
          onValueChange={([value]) => {
            if (value === "memory" || value === "board") {
              props.onOpen({ view: value, reference: null });
            }
          }}
        >
          <Toggle value="memory">
            <T>Memories</T>
          </Toggle>
          <Toggle value="board">
            <T>Handoff board</T>
          </Toggle>
        </ToggleGroup>
      )}
      <FoxFeed key={reference ?? view} {...props} />
    </div>
  );
}

function FoxFeed({
  project,
  place: { view, reference },
  onOpen,
  threadRef,
  visible,
}: FoxMemoryViewProps) {
  const gt = useGT();
  const m = useMessages();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const cursor = cursors.at(-1);
  const result = useFoxQuery({ threadRef, visible }, () =>
    foxRead({
      environmentId: project.environmentId,
      input: {
        projectId: project.projectId,
        view,
        ...(cursor === undefined ? {} : { cursor }),
        ...(query === "" ? {} : { query }),
        ...(kind === "" ? {} : { kind }),
        ...(reference === null ? {} : { reference }),
      },
    }),
  );
  const { refresh } = result;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reload notes written while the window was unfocused
  useEffect(() => {
    if (!visible || view !== "memory") return;
    const whenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", whenVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", whenVisible);
    };
  }, [visible, view, refresh]);
  const nextCursor = result.data?.nextCursor;
  const entries = result.data?.entries ?? [];

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {reference !== null ? (
          <Button size="sm" variant="outline" onClick={() => onOpen({ view, reference: null })}>
            <T>Back to feed</T>
          </Button>
        ) : view === "memory" ? (
          <form
            className="flex min-w-0 flex-1 items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const nextQuery = search.trim();
              if (nextQuery === query && cursors.length === 0) {
                result.refresh();
                return;
              }
              setCursors([]);
              setQuery(nextQuery);
            }}
          >
            <InputGroup className="min-w-0 flex-1">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                aria-label={gt`Search memories`}
                placeholder={gt`Search memories`}
                value={search}
                maxLength={200}
                onChange={(event) => {
                  setSearch(event.target.value);
                  if (event.target.value === "") {
                    setQuery("");
                    setCursors([]);
                  }
                }}
              />
            </InputGroup>
            <Button type="submit" size="sm" variant="outline">
              <T>Search</T>
            </Button>
          </form>
        ) : (
          <Select
            value={kind}
            onValueChange={(value) => {
              setKind(value ?? "");
              setCursors([]);
            }}
          >
            <SelectTrigger className="min-w-0 flex-1" aria-label={gt`Filter handoffs by kind`}>
              <SelectValue>
                {(value) => m(HANDOFF_KINDS.find(([kind]) => kind === value)?.[1] ?? value)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {HANDOFF_KINDS.map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {m(label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        <FoxRefreshButton
          size="sm"
          isPending={result.isPending}
          onRefresh={() => {
            if (cursors.length > 0) setCursors([]);
            else result.refresh();
          }}
        />
      </div>
      {result.error ? (
        <FoxQueryProblem
          environmentId={project.environmentId}
          projectId={project.projectId}
          worktreePath={null}
          failure={result.failure}
          error={result.error}
          onRetry={result.refresh}
        />
      ) : result.isPending && result.data === null ? (
        <p className="text-sm text-muted-foreground" role="status">
          <T>Loading…</T>
        </p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground" role="status">
          {query === "" && kind === "" && cursors.length === 0 && reference === null
            ? view === "memory"
              ? gt`No memories.`
              : gt`No handoffs.`
            : reference !== null && view === "board"
              ? nextCursor == null
                ? gt`Handoff not found.`
                : gt`Handoff not found on this page.`
              : view === "memory"
                ? gt`No memories found.`
                : gt`No handoffs found.`}
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-md border border-border/60">
          {entries.map((entry) => (
            <FoxFeedEntry
              key={entry.handle}
              entry={entry}
              onOpen={(handle) => onOpen({ view, reference: handle })}
            />
          ))}
        </ul>
      )}
      {(cursors.length > 0 || nextCursor != null) && (
        <div className="flex justify-between gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={cursors.length === 0}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            <T>Previous page</T>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={nextCursor == null || result.isPending}
            onClick={() => {
              if (nextCursor != null) setCursors([...cursors, nextCursor]);
            }}
          >
            <T>Next page</T>
          </Button>
        </div>
      )}
    </>
  );
}

function FoxFeedEntry({ entry, onOpen }: { entry: FoxEntry; onOpen: (handle: string) => void }) {
  const gt = useGT();
  const parent = entry.parent;
  return (
    <li className="space-y-1 px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        <button
          type="button"
          className="cursor-pointer font-mono underline-offset-2 hover:underline"
          onClick={() => onOpen(entry.handle)}
        >
          {entry.handle}
        </button>
        <span>{entry.kind}</span>
        {entry.at && <time dateTime={entry.at}>{entry.at.slice(0, 10)}</time>}
        {entry.author && <span>{entry.author}</span>}
        {entry.topic && <span>#{entry.topic}</span>}
      </div>
      <p className="wrap-anywhere font-medium">{entry.title}</p>
      {entry.body && entry.body !== entry.title && (
        <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">{entry.body}</p>
      )}
      {(entry.claimedBy || parent) && (
        <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {entry.claimedBy && <span>{gt`Claimed by ${{ agent: entry.claimedBy }}`}</span>}
          {parent && (
            <button
              type="button"
              className="cursor-pointer underline-offset-2 hover:underline"
              onClick={() => onOpen(parent)}
            >
              {gt`Parent ${{ handoff: parent }}`}
            </button>
          )}
        </div>
      )}
    </li>
  );
}
