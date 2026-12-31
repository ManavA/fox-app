import type { FileDiffMetadata } from "@pierre/diffs";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, Undo2Icon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { resolveFileDiffPath } from "~/lib/diffRendering";
import { readLocalApi } from "~/localApi";

import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/menu";
import {
  blockAt,
  blockLines,
  type ChangedBlock,
  type ChangedRow,
  changedBlocks,
  changedRowOf,
} from "./changedBlocks";
import type { DiffUndo } from "./useDiffUndo";

const MOST_MENU_BLOCKS = 30;

const canUndoFile = (fileDiff: FileDiffMetadata) =>
  fileDiff.cacheKey?.endsWith(":pending") !== true &&
  (fileDiff.hunks.length > 0 || fileDiff.type === "rename-pure");

/** The file header's menu: the whole file, or one block of it. */
export function DiffFileUndo({
  fileDiff,
  blocks: withBlocks,
  undo,
}: {
  readonly fileDiff: FileDiffMetadata;
  /** False while the view hides whitespace: its blocks are not those of the file. */
  readonly blocks: boolean;
  readonly undo: DiffUndo;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (!canUndoFile(fileDiff)) return null;
  const path = resolveFileDiffPath(fileDiff);
  const blocks = open && withBlocks ? changedBlocks(fileDiff) : [];
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={<Button size="icon-xs" variant="ghost-muted" />}
        aria-label={gt`Undo changes in ${{ file: path }}`}
        disabled={undo.busy}
      >
        <Undo2Icon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onClick={() => undo.undo(path)}>
          <T>Undo this file</T>
        </DropdownMenuItem>
        {blocks.length > 1
          ? blocks.slice(0, MOST_MENU_BLOCKS).map((block) => {
              const [from, to] = blockLines(block);
              return (
                <DropdownMenuItem
                  key={`${block.oldStart}:${block.newStart}`}
                  onClick={() => undo.undo(path, block)}
                >
                  {from === to
                    ? gt`Undo line ${{ line: from }}`
                    : gt`Undo lines ${{ from }} to ${{ to }}`}
                </DropdownMenuItem>
              );
            })
          : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface Hovered {
  readonly path: string;
  readonly block: ChangedBlock;
  readonly top: number;
}

/**
 * Wraps the diff: the changed block under the pointer, or tapped, gets an Undo button, and a right
 * click on it a menu.
 */
export function DiffBlockUndo({
  files,
  undo,
  children,
}: {
  readonly files: ReadonlyArray<{ readonly fileKey: string; readonly fileDiff: FileDiffMetadata }>;
  readonly undo: DiffUndo | null;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastRow = useRef<HTMLElement | null>(null);
  const [hovered, setHovered] = useState<Hovered | null>(null);
  const clear = () => {
    lastRow.current = null;
    setHovered(null);
  };
  const find = (changed: ChangedRow | null) => {
    const key = changed?.host
      .querySelector("[data-diff-file-key]")
      ?.getAttribute("data-diff-file-key");
    const file = files.find(({ fileKey }) => fileKey === key);
    const block = changed && file ? blockAt(changedBlocks(file.fileDiff), changed) : null;
    return file && block ? { path: resolveFileDiffPath(file.fileDiff), block } : null;
  };
  const point = (event: Event) => {
    if (undo === null) return;
    const changed = changedRowOf(event);
    if (changed === null) {
      // The pointer is on the button itself then.
      if (!(event.target instanceof Element && event.target.closest("[data-diff-block-undo]"))) {
        clear();
      }
      return;
    }
    if (changed.row === lastRow.current) return;
    lastRow.current = changed.row;
    const found = find(changed);
    const root = rootRef.current;
    if (!found || !root) return clear();
    const top = changed.row.getBoundingClientRect().top - root.getBoundingClientRect().top;
    setHovered((current) =>
      current?.block.newStart === found.block.newStart &&
      current.block.oldStart === found.block.oldStart &&
      current.path === found.path
        ? current
        : { ...found, top: Math.max(0, top) },
    );
  };
  const showMenu = async (event: MouseEvent) => {
    const api = readLocalApi();
    const found = find(changedRowOf(event));
    if (!undo || !api || !found) return;
    event.preventDefault();
    const picked = await api.contextMenu.show(
      [
        { id: "block" as const, label: gt`Undo this block` },
        { id: "file" as const, label: gt`Undo this file` },
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (picked) undo.undo(found.path, picked === "block" ? found.block : undefined);
  };
  return (
    <div
      ref={rootRef}
      className="relative h-full min-h-0"
      onPointerMove={(event) => {
        if (event.pointerType === "mouse" && event.buttons === 0) point(event.nativeEvent);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") clear();
      }}
      onClick={(event) => point(event.nativeEvent)}
      onScrollCapture={clear}
      onContextMenu={(event) => {
        // Selected text keeps the menu that copies it.
        if (!event.defaultPrevented && window.getSelection()?.isCollapsed !== false) {
          void showMenu(event.nativeEvent);
        }
      }}
    >
      {children}
      {undo && hovered ? (
        <Button
          data-diff-block-undo
          size="xs"
          variant="secondary"
          className="absolute end-4 z-10"
          style={{ top: hovered.top }}
          disabled={undo.busy}
          onClick={(event) => {
            event.stopPropagation();
            undo.undo(hovered.path, hovered.block);
            clear();
          }}
        >
          <Undo2Icon />
          {gt({ context: "verb, takes a change back" })`Undo`}
        </Button>
      ) : null}
    </div>
  );
}

export function UndoneChanges({ undo }: { readonly undo: DiffUndo | null }) {
  const gt = useGT();
  const [latest, ...older] = undo?.undone ?? [];
  if (!undo || !latest) return null;
  const restore = gt({ context: "verb, brings an undone change back" })`Restore`;
  const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1 truncate">
        {gt`Undone in ${{ file: name(latest.path) }}`}
      </span>
      {older.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="xs" variant="ghost" />}>
            {gt`${{ count: older.length }} more`}
            <ChevronDownIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {older.map((entry) => (
              <DropdownMenuItem key={entry.undoId} onClick={() => undo.restore(entry.undoId)}>
                {gt`Restore ${{ file: name(entry.path) }}`}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <Button
        size="xs"
        variant="outline"
        disabled={undo.busy}
        onClick={() => undo.restore(latest.undoId)}
      >
        {restore}
      </Button>
    </div>
  );
}
