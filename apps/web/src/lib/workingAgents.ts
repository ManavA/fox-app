import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import { readThreadShells } from "../state/entities";

/** Whether agents work for this chat now. Archiving the chat stops them. */
export const hasWorkingAgents = ({ environmentId, threadId }: ScopedThreadRef) =>
  readThreadShells().some(
    (shell) =>
      shell.environmentId === environmentId &&
      shell.lineage.parentThreadId === threadId &&
      shell.lineage.relationshipToParent === "subagent" &&
      !threadRuntimeCanArchive(shell.runtime),
  );

/** Whether the agent of this chat itself works or waits for an answer. Archiving stops it too. */
export const agentWorks = ({ environmentId, threadId }: ScopedThreadRef) =>
  readThreadShells().some(
    (shell) =>
      shell.environmentId === environmentId &&
      shell.id === threadId &&
      !threadRuntimeCanArchive(shell.runtime),
  );

export const archiveQuestion = (thread: ScopedThreadRef, title: string, m: MessageResolver) =>
  [
    m(msg`Archive chat "${{ title }}"?`),
    ...(hasWorkingAgents(thread) ? [m(msg("The agents that work for it stop too."))] : []),
  ].join("\n");
