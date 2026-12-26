import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { FoxError, type FoxEntry, type FoxReadInput } from "@t3tools/contracts/fox";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { BookOpenIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { foxRead } from "../../state/fox";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const isFoxError = Schema.is(FoxError);
const referencePattern = /^(memory|board)\/(h:[0-9a-f]+)$/;

export function FoxProjectPanel({
  project,
  workspaceRoot,
}: {
  project: ScopedProjectRef;
  workspaceRoot: string;
}) {
  const [open, setOpen] = useState(false);
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  const prefix = `fox/${encodeURIComponent(project.environmentId)}/${encodeURIComponent(project.projectId)}/`;
  const referenceMatch = hash.startsWith(prefix)
    ? referencePattern.exec(hash.slice(prefix.length))
    : null;
  const reference = referenceMatch?.[2];
  const referenceView = referenceMatch?.[1];
  const visible = open || reference !== undefined;
  const clearReference = () => void navigate({ to: ".", search: true, hash: "" });

  return (
    <Dialog
      open={visible}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen && reference !== undefined) clearReference();
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <BookOpenIcon />
        <T>Memory and handoffs</T>
      </DialogTrigger>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Memory and handoffs</T>
          </DialogTitle>
          <DialogDescription className="break-all">{workspaceRoot}</DialogDescription>
        </DialogHeader>
        {visible && (
          <FoxProjectViews
            project={project}
            prefix={prefix}
            reference={reference}
            referenceView={
              referenceView === "memory" || referenceView === "board" ? referenceView : undefined
            }
            clearReference={() => {
              setOpen(true);
              clearReference();
            }}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function FoxProjectViews({
  project,
  prefix,
  reference,
  referenceView,
  clearReference,
}: {
  project: ScopedProjectRef;
  prefix: string;
  reference: string | undefined;
  referenceView: FoxReadInput["view"] | undefined;
  clearReference: () => void;
}) {
  const gt = useGT();
  const [selectedView, setSelectedView] = useState<FoxReadInput["view"]>(referenceView ?? "memory");
  const view = referenceView ?? selectedView;
  return (
    <DialogPanel>
      <ToggleGroup
        aria-label={gt`Fox project views`}
        value={[view]}
        onValueChange={([value]) => {
          if (value === "memory" || value === "board") {
            setSelectedView(value);
            if (reference !== undefined) clearReference();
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
      <FoxFeed
        key={reference ?? view}
        project={project}
        view={view}
        prefix={prefix}
        reference={reference}
        onClearReference={() => {
          setSelectedView(view);
          clearReference();
        }}
      />
    </DialogPanel>
  );
}

function FoxFeed({
  project,
  view,
  prefix,
  reference,
  onClearReference,
}: {
  project: ScopedProjectRef;
  view: FoxReadInput["view"];
  prefix: string;
  reference: string | undefined;
  onClearReference: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const cursor = cursors.at(-1);
  const result = useEnvironmentQuery(
    foxRead({
      environmentId: project.environmentId,
      input: {
        projectId: project.projectId,
        view,
        ...(cursor === undefined ? {} : { cursor }),
        ...(query === "" ? {} : { query }),
        ...(kind === "" ? {} : { kind }),
        ...(reference === undefined ? {} : { reference }),
      },
    }),
  );
  const reason = isFoxError(result.failure) ? result.failure.reason : null;
  const nextCursor = result.data?.nextCursor;
  const entries = result.data?.entries ?? [];

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {reference !== undefined ? (
          <Button size="sm" variant="outline" onClick={onClearReference}>
            <T>Back to feed</T>
          </Button>
        ) : view === "memory" ? (
          <form
            className="flex min-w-0 flex-1 gap-2"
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
            <SelectTrigger aria-label={gt`Filter handoffs by kind`}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="">
                <T>All kinds</T>
              </SelectItem>
              <SelectItem value="packet">
                <T>Packets</T>
              </SelectItem>
              <SelectItem value="handoff">
                <T>Handoffs</T>
              </SelectItem>
              <SelectItem value="request">
                <T>Requests</T>
              </SelectItem>
              <SelectItem value="report">
                <T>Reports</T>
              </SelectItem>
              <SelectItem value="claim">
                <T>Claims</T>
              </SelectItem>
              <SelectItem value="decision">
                <T>Decisions</T>
              </SelectItem>
              <SelectItem value="question">
                <T>Questions</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        )}
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={gt`Refresh`}
          disabled={result.isPending}
          onClick={() => {
            if (cursors.length > 0) setCursors([]);
            else result.refresh();
          }}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      {result.error ? (
        <p className="text-sm text-muted-foreground" role="status">
          {reason === "missing"
            ? gt`Fox is unavailable on this project's host.`
            : reason === "unindexed"
              ? gt`This project is not indexed by Fox.`
              : reason === "not-found"
                ? gt`This project is no longer available.`
                : reason === "too-old"
                  ? gt`Update fox to a version that supports read-only diagnostics.`
                  : result.error}
        </p>
      ) : result.isPending && result.data === null ? (
        <p className="text-sm text-muted-foreground" role="status">
          <T>Loading…</T>
        </p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground" role="status">
          {reference !== undefined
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
            <FoxFeedEntry key={entry.handle} entry={entry} linkPrefix={`${prefix}${view}/`} />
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

function FoxFeedEntry({ entry, linkPrefix }: { entry: FoxEntry; linkPrefix: string }) {
  const gt = useGT();
  const parent = entry.parent;
  return (
    <li className="space-y-1 px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        <Link
          className="font-mono underline-offset-2 hover:underline"
          to="."
          search={true}
          hash={`${linkPrefix}${entry.handle}`}
        >
          {entry.handle}
        </Link>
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
            <Link
              className="underline-offset-2 hover:underline"
              to="."
              search={true}
              hash={`${linkPrefix}${parent}`}
            >
              {gt`Parent ${{ handoff: parent }}`}
            </Link>
          )}
        </div>
      )}
    </li>
  );
}
