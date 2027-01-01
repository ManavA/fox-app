import { useAtomValue } from "@effect/atom-react";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { homeEnvironment, supportsResultHomeAtom } from "./resultHome";

/** What this chat itself changed, read again after each of its turns and workspace changes. */
export function useChatChanges(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly enabled: boolean;
  readonly patch: boolean;
  readonly ignoreWhitespace: boolean;
  readonly revision: string | null;
}) {
  const { threadRef } = input;
  const thread = useQuietThreadShell(input.enabled ? threadRef : null);
  const runState = `${thread?.runtime?.status ?? ""}:${thread?.latestRun?.runId ?? ""}`;
  return useEnvironmentQuery(
    input.enabled && threadRef !== null && thread !== null
      ? revisionedQuery(
          homeEnvironment.chatChanges({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              patch: input.patch,
              ignoreWhitespace: input.ignoreWhitespace,
            },
          }),
          `${input.revision ?? ""}:${runState}`,
        )
      : null,
  );
}

const unsupportedAtom = Atom.make(false);

export const useSupportsChatChanges = (threadRef: ScopedThreadRef | null) =>
  useAtomValue(threadRef ? supportsResultHomeAtom(threadRef.environmentId) : unsupportedAtom);
