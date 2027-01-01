import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FoxEntry } from "@t3tools/contracts/fox";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { foxFind, foxRead } from "../../state/fox";
import { useDebouncedValue, useProjectPathSearch, useThreadSearch } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { savedSkillsEnvironment } from "../../state/savedSkills";
import { useServerConfigs } from "../../state/entities";

const FIND_DELAY_MS = 160;
const NOTE_PAGES = 4;
const FILES = 6;

/** The newest notes of a project, a few pages of them, read when a search first asks. */
const projectNotesAtom = Atom.family((key: string) => {
  const [environmentId, projectId] = JSON.parse(key) as [
    EnvironmentId,
    ScopedProjectRef["projectId"],
  ];
  return Atom.make((get): ReadonlyArray<FoxEntry> => {
    const notes: FoxEntry[] = [];
    let cursor: number | undefined;
    for (let page = 0; page < NOTE_PAGES; page++) {
      const input = {
        projectId,
        view: "memory" as const,
        ...(cursor === undefined ? {} : { cursor }),
      };
      const read = AsyncResult.getOrElse(get(foxRead({ environmentId, input })), () => null);
      if (read === null) break;
      notes.push(...read.entries);
      if (read.nextCursor === null) break;
      cursor = read.nextCursor;
    }
    return notes;
  }).pipe(Atom.withLabel(`web:ask-notes:${key}`));
});
const noNotesAtom = Atom.make<ReadonlyArray<FoxEntry>>([]);

/** What the servers know about a request: messages, code, files, notes and saved skills. */
export function useAskSources(input: {
  readonly query: string;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly projectRef: ScopedProjectRef | null;
  readonly threadRef: ScopedThreadRef | null;
  /** False for a draft, which the server does not know yet. */
  readonly threadExists: boolean;
  readonly cwd: string | null;
  readonly wantsFailure: boolean;
}) {
  const { projectRef, threadRef, cwd } = input;
  const query = input.query.trim();
  const searching = query.length > 0;
  const configs = useServerConfigs();
  const understands = (environmentId: EnvironmentId | undefined) =>
    environmentId !== undefined &&
    configs.get(environmentId)?.environment.capabilities.plainWordSearch === true;
  const chats = useThreadSearch(input.environmentIds.filter(understands), query, {
    plainWords: true,
  });
  const settled = useDebouncedValue(query, FIND_DELAY_MS).slice(0, 200);
  const findsCode =
    searching &&
    settled.length >= 3 &&
    projectRef !== null &&
    understands(projectRef.environmentId);
  const code = useEnvironmentQuery(
    findsCode
      ? foxFind({
          environmentId: projectRef.environmentId,
          input: {
            projectId: projectRef.projectId,
            query: settled,
            ...(threadRef === null || !input.threadExists ? {} : { threadId: threadRef.threadId }),
            ...(input.wantsFailure ? { failed: true } : {}),
          },
        })
      : null,
  );
  // A file name is one or two words; a sentence goes to the index of the code.
  const namesFile = searching && query.length >= 2 && query.split(/\s+/u).length <= 3;
  const files = useProjectPathSearch(
    {
      environmentId: namesFile && threadRef !== null ? threadRef.environmentId : null,
      cwd,
      query,
      kind: "file",
    },
    FILES,
  );
  const notes = useAtomValue(
    searching && projectRef !== null
      ? projectNotesAtom(JSON.stringify([projectRef.environmentId, projectRef.projectId]))
      : noNotesAtom,
  );
  const skills = useEnvironmentQuery(
    searching && projectRef !== null
      ? savedSkillsEnvironment.list({ environmentId: projectRef.environmentId, input: {} })
      : null,
  );
  return {
    chats,
    code: findsCode && settled === query.slice(0, 200) ? (code.data?.rows ?? []) : [],
    files: namesFile && files.searchedQuery === query ? files.entries : [],
    notes,
    skills:
      skills.data?.filter(
        ({ projectId }) => projectId === null || projectId === projectRef?.projectId,
      ) ?? [],
  };
}
