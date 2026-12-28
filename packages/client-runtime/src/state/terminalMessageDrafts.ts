import type { TerminalSummary, TerminalWriteInput } from "@t3tools/contracts/terminal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

export type TerminalMessageTarget = Pick<
  TerminalWriteInput,
  "expectedPid" | "expectedSessionGeneration" | "expectedForeground" | "expectedForegroundPid"
>;

interface Draft {
  text: string;
  readonly target: TerminalMessageTarget | null;
  readonly detach: () => void;
}

const drafts = new Map<string, Draft>();

export function readTerminalMessageDraft(key: string): string {
  return drafts.get(key)?.text ?? "";
}

export function readTerminalMessageDraftTarget(key: string): TerminalMessageTarget | null {
  return drafts.get(key)?.target ?? null;
}

export function clearTerminalMessageDraft(key: string): void {
  const draft = drafts.get(key);
  drafts.delete(key);
  draft?.detach();
}

export function saveTerminalMessageDraft(
  registry: AtomRegistry.AtomRegistry,
  metadata: Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>, unknown>>,
  threadId: string,
  terminalId: string,
  key: string,
  text: string,
  target: TerminalMessageTarget | null = null,
): void {
  if (!text) {
    clearTerminalMessageDraft(key);
    return;
  }
  const draft = drafts.get(key);
  if (draft) {
    draft.text = text;
    return;
  }

  let known = false;
  const observe = (result: AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>, unknown>) => {
    if (!AsyncResult.isSuccess(result) || result.waiting) return;
    const present = result.value.some(
      (session) => session.threadId === threadId && session.terminalId === terminalId,
    );
    if (!present && known) clearTerminalMessageDraft(key);
    known ||= present;
  };
  const detach = registry.subscribe(metadata, observe);
  drafts.set(key, { text, target, detach });
  observe(registry.get(metadata));
}
