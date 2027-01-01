import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  revisionedQuery,
  workingTreeStatusRevision,
} from "@t3tools/client-runtime/state/revisionedQuery";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type HomeAdded,
  type HomeClash,
  HomeFailure,
  type HomeKind,
  type HomeStatus,
} from "@t3tools/contracts/home";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, msg, useMessages } from "gt-react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { stackedThreadToast, toastManager } from "../ui/toast";

export const homeEnvironment = orchestrationEnvironment.home;

/** Whether the person adds results as changes or as one commit; the last choice stays. */
export const useHomeKind = create<{ kind: HomeKind; setKind: (kind: HomeKind) => void }>()(
  persist((set) => ({ kind: "changes", setKind: (kind) => set({ kind }) }), {
    name: "t3code:add-to-project:v1",
  }),
);

export const supportsResultHomeAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities.resultHome ===
      true,
  ),
);

export const readSupportsResultHome = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(supportsResultHomeAtom(environmentId));

export const readCanAddToProject = (thread: {
  readonly environmentId: EnvironmentId;
  readonly worktreePath: string | null;
}) =>
  thread.worktreePath !== null &&
  readSupportsResultHome(thread.environmentId) &&
  appAtomRegistry.get(homeEnvironment.add.permissionAtom(thread.environmentId));

const runningInFolderAtom = Atom.family((key: string) => {
  const [environmentId, projectId] = JSON.parse(key) as [EnvironmentId, ProjectId];
  return Atom.make(
    (get) =>
      get(environmentThreadShells.threadShellsForProjectRefsAtom([{ environmentId, projectId }]))
        .filter((thread) => thread.worktreePath === null)
        .filter((thread) => !threadRuntimeCanArchive(thread.runtime)).length,
  );
});

/** What a new chat would share the project folder with, read again as its files and chats change. */
export const folderShareAtom = Atom.family((key: string) => {
  const [environmentId, projectId, cwd] = JSON.parse(key) as [EnvironmentId, ProjectId, string];
  return Atom.make((get) => {
    const status = get(vcsEnvironment.status({ environmentId, input: { cwd } }));
    const files = workingTreeStatusRevision(Option.getOrNull(AsyncResult.value(status)));
    const running = get(runningInFolderAtom(JSON.stringify([environmentId, projectId])));
    return get(
      revisionedQuery(
        homeEnvironment.folder({ environmentId, input: { projectId } }),
        `${files ?? ""}:${running}`,
      ),
    );
  });
});

export function clashText(clash: HomeClash, m: M): string {
  switch (clash.reason) {
    case "lines":
      return m(msg("Both changed the same lines"));
    case "present":
      return m(msg("Another file is in its place"));
    case "repository":
      return m(msg("A repository inside this one"));
    case "running":
      return m(msg("Changed while it was added"));
  }
}

export function addedText(added: HomeAdded, m: M): string {
  return added.kind === "commit"
    ? m(msg("Added as a commit"))
    : m(msg({ context: "a result is now in the project" })`Added`);
}

const isHomeFailure = Schema.is(HomeFailure);

/** The actions that move a result, with what a person needs next in the same notice. */
export function useResultHome() {
  const m = useMessages();
  const options = { reportFailure: false } as const;
  const addCommand = useAtomCommand(homeEnvironment.add, options);
  const undoCommand = useAtomCommand(homeEnvironment.undo, options);
  const fitCommand = useAtomCommand(homeEnvironment.fit, options);
  const removeCommand = useAtomCommand(homeEnvironment.removeCopy, options);

  return (ref: ScopedThreadRef | null) => {
    const failed = (title: string, error: unknown) => {
      const clashes = isHomeFailure(error) ? (error.clashes ?? []) : [];
      const canFit =
        isHomeFailure(error) &&
        error.code === "clash" &&
        clashes.some(({ reason }) => reason === "lines");
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description:
            clashes.length > 0
              ? clashes
                  .slice(0, 5)
                  .map(({ path }) => path)
                  .join("\n")
              : (thrownErrorMessage(error, m) ?? m(msg("An error occurred."))),
          ...(canFit
            ? {
                actionProps: {
                  children: m(msg("Let the agent fit it")),
                  onClick: () => void fit(),
                },
              }
            : {}),
        }),
      );
      return null;
    };

    const add = async (kind: HomeKind, options?: { readonly notice?: boolean }) => {
      if (ref === null) return null;
      const result = await addCommand({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, kind },
      });
      if (result._tag === "Failure") {
        return failed(m(msg("Not added to the project")), squashAtomCommandFailure(result));
      }
      const { added } = result.value;
      if (options?.notice && added) {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: addedText(added, m),
            actionProps: { children: m(msg("Undo")), onClick: () => void undo(added.id) },
          }),
        );
      }
      return result.value;
    };
    const undo = async (id: string): Promise<HomeStatus | null> => {
      if (ref === null) return null;
      const result = await undoCommand({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, id },
      });
      return result._tag === "Failure"
        ? failed(m(msg("Not undone")), squashAtomCommandFailure(result))
        : result.value;
    };
    const fit = async (): Promise<HomeStatus | null> => {
      if (ref === null) return null;
      const result = await fitCommand({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId },
      });
      return result._tag === "Failure"
        ? failed(m(msg("The agent did not start")), squashAtomCommandFailure(result))
        : result.value;
    };
    const removeCopy = async (seen?: string): Promise<HomeStatus | null> => {
      if (ref === null) return null;
      const result = await removeCommand({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, ...(seen === undefined ? {} : { seen }) },
      });
      return result._tag === "Failure"
        ? failed(m(msg("The copy was not removed")), squashAtomCommandFailure(result))
        : result.value;
    };
    return { add, undo, fit, removeCopy };
  };
}

export function useResultHomeActions(ref: ScopedThreadRef | null) {
  return useResultHome()(ref);
}
