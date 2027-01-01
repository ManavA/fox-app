import type { FileDiffMetadata } from "@pierre/diffs";

import { isElementOfAnyWindow } from "~/lib/ownerWindow";

/** Changed lines that stand together, as the server's diff has them. */
export interface ChangedBlock {
  readonly newStart: number;
  readonly oldStart: number;
  readonly removed: ReadonlyArray<string>;
  readonly added: ReadonlyArray<string>;
}

const plain = (lines: ReadonlyArray<string>, from: number, count: number) =>
  lines.slice(from, from + count).map((line) => line.replace(/\r?\n$/, ""));

export function changedBlocks(fileDiff: FileDiffMetadata): ReadonlyArray<ChangedBlock> {
  return fileDiff.hunks.flatMap((hunk) => {
    const newFirst = hunk.additionStart + (hunk.additionCount === 0 ? 1 : 0);
    const oldFirst = hunk.deletionStart + (hunk.deletionCount === 0 ? 1 : 0);
    return hunk.hunkContent.flatMap((content) =>
      content.type === "change"
        ? {
            newStart: newFirst + content.additionLineIndex - hunk.additionLineIndex,
            oldStart: oldFirst + content.deletionLineIndex - hunk.deletionLineIndex,
            removed: plain(fileDiff.deletionLines, content.deletionLineIndex, content.deletions),
            added: plain(fileDiff.additionLines, content.additionLineIndex, content.additions),
          }
        : [],
    );
  });
}

/** Added lines by their new number; a block that only removes by its old ones. */
export const blockLines = (block: ChangedBlock): readonly [number, number] =>
  block.added.length > 0
    ? [block.newStart, block.newStart + block.added.length - 1]
    : [block.oldStart, block.oldStart + block.removed.length - 1];

export interface ChangedRow {
  readonly row: HTMLElement;
  readonly host: HTMLElement;
  readonly side: "additions" | "deletions";
  readonly line: number;
}

/** The changed diff line that an event happened on. */
export function changedRowOf(event: Event): ChangedRow | null {
  const path = event.composedPath().filter(isElementOfAnyWindow);
  const row = path.find((node) => node.hasAttribute("data-line-type")) as HTMLElement | undefined;
  const root = row?.getRootNode();
  const type = row?.getAttribute("data-line-type");
  if (!row || !root || !("host" in root) || !type?.startsWith("change-")) return null;
  const line = Number(row.getAttribute("data-line") ?? row.getAttribute("data-column-number"));
  if (!Number.isInteger(line) || line < 1) return null;
  return {
    row,
    host: root.host as HTMLElement,
    side: type === "change-deletion" ? "deletions" : "additions",
    line,
  };
}

export const blockAt = (
  blocks: ReadonlyArray<ChangedBlock>,
  { side, line }: Pick<ChangedRow, "side" | "line">,
): ChangedBlock | null =>
  blocks.find((block) => {
    const start = side === "additions" ? block.newStart : block.oldStart;
    const { length } = side === "additions" ? block.added : block.removed;
    return line >= start && line < start + length;
  }) ?? null;
