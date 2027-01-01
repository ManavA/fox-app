import { clashesForThread, otherClashAgent } from "@t3tools/client-runtime/state/orchestration";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import { useAtomValue } from "@effect/atom-react";
import { parseDiffFromFile } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { part, plural, useGT } from "gt-react";
import { GitCompareArrowsIcon } from "lucide-react";
import { useState, type ReactNode, type SyntheticEvent } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { useDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface ClashPlace {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const NO_WORKERS: ReadonlySet<string> = new Set();

function useClashes(
  { environmentId, threadId }: ClashPlace,
  group: boolean,
  workers: ReadonlySet<string> = NO_WORKERS,
): ReadonlyArray<CollisionClash> {
  const { data } = useEnvironmentQuery(
    orchestrationEnvironment.swarm.subscribe({
      environmentId,
      input: group ? { threadId } : { clashesOnly: true },
    }),
  );
  if (workers.size === 0) return clashesForThread(data, threadId, group);
  return (data?.clashes ?? []).filter(({ left, right }) =>
    [...left.threadIds, ...right.threadIds].some((id) => id === threadId || workers.has(id)),
  );
}

/** How many other chats clash with this one; a group may clash only within itself. */
function countClashes(
  clashes: ReadonlyArray<CollisionClash>,
  threadId: ThreadId,
  workers: ReadonlySet<string> = NO_WORKERS,
) {
  const others = new Set<string>();
  const outside: Array<{ readonly chat: string; readonly symbol: string }> = [];
  const inside = new Set<string>();
  for (const { left, right, symbol } of clashes) {
    const [ownLeft, ownRight] = [left, right].map((side) =>
      side.threadIds.some((id) => id === threadId || workers.has(id)),
    );
    if (ownLeft === ownRight) inside.add(left.threadIds[0]!).add(right.threadIds[0]!);
    else {
      const other = ownLeft ? right : left;
      others.add(other.threadIds[0]!);
      outside.push({ chat: other.title.trim(), symbol });
    }
  }
  return {
    others: others.size,
    inside: inside.size,
    /** The one other chat by name, with the place when they clash only once. */
    only:
      others.size === 1 && outside[0]!.chat !== ""
        ? { chat: outside[0]!.chat, symbol: outside.length === 1 ? outside[0]!.symbol : null }
        : null,
  };
}

const onlyLabel = (
  { chat, symbol }: { readonly chat: string; readonly symbol: string | null },
  gt: ReturnType<typeof useGT>,
) =>
  symbol
    ? gt`Changes the same lines as ${{ chat }}: ${{ symbol }}`
    : gt`Changes the same lines as ${{ chat }}`;

/** One mark in a chat's row; the list opens from it. */
export function ClashMark({
  workerThreadIds,
  ...place
}: ClashPlace & { readonly workerThreadIds?: ReadonlySet<string> | undefined }) {
  const gt = useGT();
  const clashes = useClashes(place, false, workerThreadIds);
  if (clashes.length === 0) return null;
  const { others, inside, only } = countClashes(clashes, place.threadId, workerThreadIds);
  const label =
    others === 0
      ? gt`${plural(
          { count: inside },
          {
            one: part`${{ count: inside }} chat of this group changes the same lines`,
            other: part`${{ count: inside }} chats of this group change the same lines`,
          },
        )}`
      : only
        ? onlyLabel(only, gt)
        : gt`${plural(
            { count: others },
            {
              one: part`Changes the same lines as ${{ count: others }} chat`,
              other: part`Changes the same lines as ${{ count: others }} chats`,
            },
          )}`;
  return (
    // The menu and the dialog are children of the row for React, which opens the chat on a click.
    <span
      role="presentation"
      className="inline-flex shrink-0"
      onClick={stopPropagation}
      onDoubleClick={stopPropagation}
      onContextMenu={stopPropagation}
      onPointerDown={stopPropagation}
    >
      <ClashMenu {...place} clashes={clashes}>
        <SharedTooltipTrigger
          side="right"
          label={label}
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={label}
                  className="inline-flex cursor-pointer items-center rounded-sm text-warning-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            />
          }
        >
          <GitCompareArrowsIcon aria-hidden className="size-3.5" />
        </SharedTooltipTrigger>
      </ClashMenu>
    </span>
  );
}

/** One line in the chat for all of its clashes and those of its group. */
export function ClashLine(place: ClashPlace) {
  const gt = useGT();
  const clashes = useClashes(place, true);
  if (clashes.length === 0) return null;
  const { others, inside, only } = countClashes(clashes, place.threadId);
  return (
    <ClashMenu {...place} clashes={clashes}>
      <MenuTrigger
        render={
          <Button variant="ghost-warning" size="micro" className="max-w-full justify-start" />
        }
      >
        <GitCompareArrowsIcon aria-hidden />
        <span className="truncate text-warning-foreground">
          {others === 0
            ? gt`${plural(
                { count: inside },
                {
                  one: part`${{ count: inside }} chat of this group changes the same lines`,
                  other: part`${{ count: inside }} chats of this group change the same lines`,
                },
              )}`
            : only
              ? onlyLabel(only, gt)
              : gt`${plural(
                  { count: others },
                  {
                    one: part`Changes the same lines as ${{ count: others }} other chat`,
                    other: part`Changes the same lines as ${{ count: others }} other chats`,
                  },
                )}`}
        </span>
      </MenuTrigger>
    </ClashMenu>
  );
}

/** The whole list, for Changes. */
export function ClashList(place: ClashPlace) {
  const gt = useGT();
  const clashes = useClashes(place, false);
  const [open, setOpen] = useState<CollisionClash | null>(null);
  if (clashes.length === 0 && open === null) return null;
  return (
    <div className="flex max-h-24 shrink-0 flex-col items-start overflow-y-auto bg-muted/40 px-2 py-1">
      {clashes.map((clash) => (
        <Button
          key={clash.id}
          variant="ghost-warning"
          size="micro"
          className="max-w-full justify-start"
          onClick={() => setOpen(clash)}
        >
          <GitCompareArrowsIcon aria-hidden />
          <span className="truncate text-warning-foreground">
            {clashLabel(clash, place.threadId, gt)}
          </span>
        </Button>
      ))}
      {open === null ? null : <ClashDialog {...place} clash={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** The excerpt ends in the middle of a file, so its last line has an end. */
const wholeLines = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);

const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();

const clashLabel = (
  clash: CollisionClash,
  threadId: ThreadId,
  gt: ReturnType<typeof useGT>,
): string =>
  gt`Clashes with ${{ agent: otherClashAgent(clash, threadId) }}: ${{ symbol: clash.symbol }}`;

function ClashMenu({
  clashes,
  children,
  ...place
}: ClashPlace & {
  readonly clashes: ReadonlyArray<CollisionClash>;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState<CollisionClash | null>(null);
  return (
    <>
      <Menu>
        {children}
        <MenuPopup side="bottom" align="start" className="max-w-80">
          {clashes.map((clash) => (
            <MenuItem key={clash.id} onClick={() => setOpen(clash)}>
              <span className="truncate">{otherClashAgent(clash, place.threadId)}</span>
              <MenuItemDetail>{clash.symbol}</MenuItemDetail>
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
      {open === null ? null : <ClashDialog {...place} clash={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function ClashDialog({
  environmentId,
  threadId,
  clash,
  onClose,
}: ClashPlace & { readonly clash: CollisionClash; readonly onClose: () => void }) {
  const gt = useGT();
  const [telling, setTelling] = useState(false);
  const [told, setTold] = useState(false);
  const theme = useDiffThemeName(useRenderedAppearance());
  const tell = useAtomCommand(orchestrationEnvironment.swarm.tellClash);
  const canTell = useAtomValue(
    orchestrationEnvironment.swarm.tellClash.permissionAtom(environmentId),
  );

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{clashLabel(clash, threadId, gt)}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4 sm:grid-cols-2">
            {[clash.left, clash.right].map((side) => (
              <section key={side.threadIds[0]} className="min-w-0">
                <h3 className="mb-2 truncate text-sm">{side.title}</h3>
                <FileDiff
                  fileDiff={parseDiffFromFile(
                    { name: side.path, contents: wholeLines(side.before) },
                    { name: side.path, contents: wholeLines(side.after) },
                  )}
                  options={{
                    diffStyle: "unified",
                    theme,
                    overflow: "wrap",
                    preferredHighlighter: PREFERRED_HIGHLIGHTER,
                  }}
                />
              </section>
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          {" "}
          <Button
            disabled={!canTell || telling || told}
            onClick={async () => {
              setTelling(true);
              const work = async () => {
                const result = await tell({ environmentId, input: { id: clash.id } });
                if (result._tag === "Success") setTold(true);
              };
              await work().finally(() => setTelling(false));
            }}
          >
            {told ? gt`Told both` : gt`Tell both`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
