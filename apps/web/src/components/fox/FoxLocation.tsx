import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useRightPanelStore } from "../../rightPanelStore";

/** `path:line`, which opens the file at that line when the workspace has it. */
export function FoxLocation({
  threadRef,
  path,
  file,
  line,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly path: string;
  readonly file: string | null;
  readonly line: number;
}) {
  const label = `${file ?? path}:${line}`;
  return file === null ? (
    <span className="font-mono text-xs break-all text-muted-foreground">{label}</span>
  ) : (
    <button
      type="button"
      className="cursor-pointer rounded-sm text-start font-mono text-xs break-all text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      onClick={() => useRightPanelStore.getState().openFile(threadRef, file, line)}
    >
      {label}
    </button>
  );
}
