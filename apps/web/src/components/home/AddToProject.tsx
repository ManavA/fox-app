import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HomeStatus } from "@t3tools/contracts/home";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Group, GroupSeparator } from "../ui/group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../ui/menu";
import {
  addedText,
  clashText,
  homeEnvironment,
  supportsResultHomeAtom,
  useHomeKind,
  useResultHomeActions,
} from "./resultHome";

const SHOWN_CLASHES = 5;

export function AddToProject({
  threadRef,
  revision,
  fitOnly = false,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly revision: string | null;
  /** Shows only what keeps the result out, where another button adds it. */
  readonly fitOnly?: boolean;
}) {
  const supported = useAtomValue(supportsResultHomeAtom(threadRef.environmentId));
  const thread = useQuietThreadShell(threadRef);
  const runState = `${thread?.runtime?.status ?? ""}:${thread?.latestRun?.runId ?? ""}`;
  const query = useEnvironmentQuery(
    supported && thread?.worktreePath
      ? revisionedQuery(
          homeEnvironment.status({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId },
          }),
          `${revision ?? ""}:${runState}`,
        )
      : null,
  );
  const canAdd = useAtomValue(homeEnvironment.add.permissionAtom(threadRef.environmentId));
  const canFit = useAtomValue(homeEnvironment.fit.permissionAtom(threadRef.environmentId));
  const actions = useResultHomeActions(threadRef);
  const [busy, setBusy] = useState(false);
  if (query.data === null)
    return query.error === null || fitOnly ? null : (
      <div className="flex min-h-11 shrink-0 items-center gap-2 bg-muted/40 px-3 py-2 text-xs">
        <span className="min-w-0 flex-1 truncate text-muted-foreground" role="status">
          {query.error}
        </span>
        <Button size="xs" variant="secondary" onClick={query.refresh}>
          <T>Try again</T>
        </Button>
      </div>
    );
  if (fitOnly && query.data.state !== "clash" && query.data.state !== "fitting") return null;
  const run = (action: () => Promise<HomeStatus | null>) => {
    setBusy(true);
    void action().finally(() => {
      setBusy(false);
      query.refresh();
    });
  };
  return (
    <AddToProjectView
      status={query.data}
      busy={busy}
      canAdd={canAdd}
      canFit={canFit}
      onAdd={(kind) => run(() => actions.add(kind))}
      onUndo={(id) => run(() => actions.undo(id))}
      onFit={() => run(actions.fit)}
      onRemoveCopy={(seen) => run(() => actions.removeCopy(seen))}
    />
  );
}

export function AddToProjectView({
  status,
  busy,
  canAdd,
  canFit,
  onAdd,
  onUndo,
  onFit,
  onRemoveCopy,
}: {
  readonly status: HomeStatus;
  readonly busy: boolean;
  readonly canAdd: boolean;
  readonly canFit: boolean;
  readonly onAdd: (kind: "changes" | "commit") => void;
  readonly onUndo: (id: string) => void;
  readonly onFit: () => void;
  readonly onRemoveCopy: (seen?: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { kind, setKind } = useHomeKind();
  const { added, clashes } = status;
  if (status.state === "none" || (status.state === "empty" && added === null)) return null;
  const commitBlocked = {
    unfinished: gt`A merge is not finished`,
    "builds-on-changes": gt`Builds on changes that are not committed`,
    "no-identity": gt`Git has no name and email`,
  };
  const chosen = status.commitBlock === null ? kind : "changes";
  const offersAdd =
    status.state === "ready" || status.state === "working" || status.state === "clash";
  const target = status.target?.title;
  const removeCopy = async () => {
    const { ignored } = status;
    if (ignored && ignored.count > 0) {
      const question = [
        gt`Remove the copy? Git ignores these files, so they are only there and go away with it:`,
        ...ignored.files.slice(0, SHOWN_CLASHES),
      ];
      const more = ignored.count - Math.min(ignored.files.length, SHOWN_CLASHES);
      if (more > 0) question.push(gt`${{ count: more }} more`);
      if (!(await requestConfirmDialog(question.join("\n"), { variant: "destructive" }))) return;
    }
    onRemoveCopy(ignored?.revision);
  };
  return (
    <div
      data-add-to-project={status.state}
      className="flex shrink-0 flex-col gap-2 bg-muted/40 px-3 py-2 text-xs"
    >
      <div className="flex min-h-7 flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-muted-foreground" role="status">
          {status.state === "added" && added ? (
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <CheckIcon aria-hidden className="size-3.5" />
              {addedText(added, m)}
            </span>
          ) : status.state === "fitting" ? (
            <T>The agent is fitting it</T>
          ) : status.state === "clash" ? (
            <T>Does not fit the project</T>
          ) : status.state === "working" ? (
            <T>Working</T>
          ) : status.files === 1 ? (
            gt`1 file`
          ) : (
            gt`${{ count: status.files }} files`
          )}
        </span>
        {added && status.copyExists && canAdd ? (
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => onUndo(added.id)}>
            <T>Undo</T>
          </Button>
        ) : null}
        {status.state === "added" && status.copyExists && canAdd ? (
          <Button size="xs" variant="secondary" disabled={busy} onClick={removeCopy}>
            <T>Remove the copy</T>
          </Button>
        ) : null}
        {status.state === "clash" && canFit ? (
          <Button size="xs" disabled={busy} onClick={onFit}>
            <T>Let the agent fit it</T>
          </Button>
        ) : null}
        {offersAdd && status.state !== "clash" && canAdd ? (
          <Group>
            <Button
              size="xs"
              disabled={busy || status.state !== "ready"}
              onClick={() => onAdd(chosen)}
            >
              {target ? gt`Add to ${{ chat: target }}` : gt`Add to project`}
            </Button>
            <GroupSeparator />
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button size="icon-xs" disabled={busy} />}
                aria-label={gt`How to add it`}
              >
                <ChevronDownIcon className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={chosen}
                  onValueChange={(value) => setKind(value === "commit" ? "commit" : "changes")}
                >
                  <DropdownMenuRadioItem value="changes" closeOnClick>
                    <T>As changes</T>
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem
                    value="commit"
                    closeOnClick
                    disabled={status.commitBlock !== null}
                  >
                    <span className="flex flex-col">
                      <T>As one commit</T>
                      {status.commitBlock === null ? null : (
                        <span className="text-xs text-muted-foreground">
                          {commitBlocked[status.commitBlock]}
                        </span>
                      )}
                    </span>
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </Group>
        ) : null}
      </div>
      {status.state === "clash" ? (
        <ul className="space-y-1">
          {clashes.slice(0, SHOWN_CLASHES).map((clash) => (
            <li key={clash.path} className="flex min-w-0 flex-wrap gap-x-2">
              <span dir="ltr" className="min-w-0 truncate font-mono">
                {clash.path}
              </span>
              <span className="text-muted-foreground">{clashText(clash, m)}</span>
            </li>
          ))}
          {clashes.length > SHOWN_CLASHES ? (
            <li className="text-muted-foreground">
              {gt`${{ count: clashes.length - SHOWN_CLASHES }} more`}
            </li>
          ) : null}
        </ul>
      ) : null}
      {status.leftOut.length > 0 ? (
        <p className="text-muted-foreground">
          {gt`Stays in the copy: ${{ names: status.leftOut.join(", ") }}`}
        </p>
      ) : null}
      {status.state === "added" && added?.hooksNotRun?.length ? (
        <p className="text-muted-foreground">
          {gt`Not run: ${{ hooks: added.hooksNotRun.join(", ") }}`}
        </p>
      ) : null}
    </div>
  );
}
