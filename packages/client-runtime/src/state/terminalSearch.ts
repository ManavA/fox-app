import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { foldSearchQuery, scoreSearchTerms } from "@t3tools/shared/paletteSearch";
import { ThreadId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  AGENT_TERMINAL_ID,
  NATIVE_TERMINAL_AGENTS,
  readNativeTerminalId,
  type TerminalProgramStatus,
  type TerminalSummary,
} from "@t3tools/contracts/terminal";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type M } from "gt-i18n";
import { scopedThreadKey } from "../environment/index.ts";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { createTerminalEnvironmentAtoms } from "./terminal.ts";

const stateOrder = { blocked: 0, error: 1, working: 2, done: 3, idle: 4 } as const;

interface SearchableTerminal {
  readonly title: string;
  readonly project: string;
  readonly folder: string;
  readonly worktree?: string | undefined;
  readonly program: string;
  readonly programTitle?: string;
  readonly state: TerminalProgramStatus["state"];
  readonly updatedAt: number;
  readonly current: boolean;
}

export function searchPaletteTerminals<T extends SearchableTerminal>(
  terminals: readonly T[],
  query: string,
): T[] {
  const folded = foldSearchQuery(query);
  if (!folded) return [];
  return terminals
    .flatMap((terminal) => {
      const match = scoreSearchTerms(folded, [
        terminal.title,
        terminal.programTitle ?? "",
        terminal.program,
        terminal.project,
        terminal.folder,
        terminal.worktree ?? "",
      ]);
      return match ? [{ terminal, score: match.score }] : [];
    })
    .sort(
      (a, b) =>
        Number(foldSearchQuery(b.terminal.title) === folded) -
          Number(foldSearchQuery(a.terminal.title) === folded) ||
        Number(a.terminal.current) - Number(b.terminal.current) ||
        b.score - a.score ||
        stateOrder[a.terminal.state] - stateOrder[b.terminal.state] ||
        b.terminal.updatedAt - a.terminal.updatedAt,
    )
    .map(({ terminal }) => terminal);
}

export function terminalSearchSubject(
  terminal: TerminalSummary,
  project: string,
  current: boolean,
  m: M,
  chatTitle?: string,
): SearchableTerminal {
  const native = readNativeTerminalId(terminal.terminalId);
  const state =
    terminal.programStatus?.state ??
    (terminal.status === "error" || (terminal.exitCode !== null && terminal.exitCode !== 0)
      ? "error"
      : terminal.hasRunningSubprocess
        ? "working"
        : "idle");
  return {
    title:
      terminal.terminalId === AGENT_TERMINAL_ID && chatTitle !== undefined
        ? chatTitle
        : resolveTerminalSessionLabel(terminal.terminalId, terminal, m),
    project,
    folder: terminal.cwd,
    worktree: terminal.worktreePath ?? undefined,
    program: terminal.programName ?? (native ? NATIVE_TERMINAL_AGENTS[native.agent].label : ""),
    programTitle: terminal.programTitle ?? "",
    state,
    current,
    updatedAt: Date.parse(terminal.updatedAt) || 0,
  };
}

const terminalSearchStatus = {
  blocked: msg("Needs you"),
  error: msg("Failed"),
  working: msg("Working"),
  done: msg("New result"),
};

export function terminalSearchDescription(
  terminal: SearchableTerminal,
  environment: string | undefined,
  m: M,
): string {
  return [
    terminal.project,
    terminal.state === "idle" ? "" : m(terminalSearchStatus[terminal.state]),
    environment,
    terminal.current ? m(msg("Current")) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function createTerminalSearchMetadata(
  metadata: ReturnType<typeof createTerminalEnvironmentAtoms>["metadata"],
  canRead: (get: Atom.AtomContext, environmentId: EnvironmentId) => boolean,
) {
  return Atom.family((environmentIds: readonly EnvironmentId[]) =>
    Atom.make((get) =>
      environmentIds.flatMap((environmentId) => {
        if (!canRead(get, environmentId)) return [];
        const view = get(metadata({ environmentId, input: null }));
        return AsyncResult.getOrElse(view, () => []).map((terminal) => ({
          ref: { environmentId, threadId: ThreadId.make(terminal.threadId) },
          terminal,
        }));
      }),
    ),
  );
}

export function searchThreadTerminals(
  entries: ReadonlyArray<{ readonly ref: ScopedThreadRef; readonly terminal: TerminalSummary }>,
  threads: ReadonlyArray<{
    readonly id: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly archivedAt: string | null;
  }>,
  projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly title: string;
  }>,
  query: string,
  m: M,
  current?: (ref: ScopedThreadRef, terminalId: string) => boolean,
) {
  if (!query.trim() || query.startsWith(">")) return [];
  const threadsByKey = new Map(
    threads.map((thread) => [scopedThreadKey({ ...thread, threadId: thread.id }), thread] as const),
  );
  const projectsByKey = new Map(
    projects.map(
      (project) => [JSON.stringify([project.environmentId, project.id]), project.title] as const,
    ),
  );
  return searchPaletteTerminals(
    entries.flatMap((entry) => {
      const thread = threadsByKey.get(scopedThreadKey(entry.ref));
      if (!thread || thread.archivedAt !== null) return [];
      return [
        {
          ...entry,
          ...terminalSearchSubject(
            entry.terminal,
            projectsByKey.get(JSON.stringify([thread.environmentId, thread.projectId])) ?? "",
            current?.(entry.ref, entry.terminal.terminalId) === true,
            m,
          ),
        },
      ];
    }),
    query,
  );
}
