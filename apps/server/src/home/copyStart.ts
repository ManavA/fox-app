import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { HomeFailure } from "@t3tools/contracts/home";
import * as Context from "effect/Context";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { type HomeGit, makeHomeGit } from "./homeGit.ts";
import { type HomeCopy, type HomeStore, makeHomeStore } from "./homeStore.ts";

export const refOf = (threadId: ThreadId, name: string) => `${Base64Url.encode(threadId)}/${name}`;

/** Notes what a chat's own copy began with: its result is all that differs from it later. */
export const saveStart = Effect.fn("home.saveStart")(function* (
  git: HomeGit,
  store: HomeStore,
  threadId: ThreadId,
  copy: string,
  start: string,
) {
  const root = yield* git.rootOf(copy);
  yield* git.keepTree(root, start, refOf(threadId, "start"));
  yield* git.keepTree(root, start, refOf(threadId, "base"));
  const row: HomeCopy = { threadId, worktreePath: copy, start, base: start, fit: null };
  yield* store.saveCopy(row).pipe(
    Effect.tapError((error) => Effect.logWarning("Could not note a copy's start", error)),
    Effect.mapError(
      () => new HomeFailure({ code: "git", detail: "Fox could not keep its own records." }),
    ),
  );
  return row;
});

/** The files a copy has when only its branch is checked out, without the branch's own commits. */
export const branchStart = Effect.fn("home.branchStart")(function* (
  git: HomeGit,
  copy: string,
  folder: string,
) {
  const [mine, theirs] = [yield* git.headOf(copy), yield* git.headOf(folder)];
  const shared = mine === null || theirs === null ? null : yield* git.mergeBase(copy, mine, theirs);
  return yield* git.treeOfCommit(copy, shared ?? mine);
});

/** For the launch of a chat: the project's present files, and a new copy that begins with them. */
export class CopyStart extends Context.Service<
  CopyStart,
  {
    /** A commit in Fox's own ref space; the folder, its index and its branches stay as they are. */
    readonly present: (
      folder: string,
      threadId: ThreadId,
    ) => Effect.Effect<{ readonly commit: string; readonly head: string | null }, HomeFailure>;
    readonly headOf: (
      folder: string,
      snapshot: string,
    ) => Effect.Effect<string | null, HomeFailure>;
    readonly begin: (input: {
      readonly threadId: ThreadId;
      readonly copy: string;
      /** Without one the copy begins with its commit. */
      readonly snapshot?: string | undefined;
    }) => Effect.Effect<void, HomeFailure>;
    /**
     * A copy that the person removed after adding its result begins again with the project. One
     * whose folder went away has only its branch, so its result is only the branch's commits.
     */
    readonly again: (input: {
      readonly threadId: ThreadId;
      readonly copy: string;
      readonly folder: string;
    }) => Effect.Effect<void>;
  }
>()("t3/home/copyStart") {}

const make = Effect.gen(function* () {
  const git = yield* makeHomeGit;
  const store = yield* makeHomeStore;
  const present = Effect.fn("CopyStart.present")(function* (folder: string, threadId: ThreadId) {
    return yield* git.present(folder, refOf(threadId, "present"));
  });
  const begin: CopyStart["Service"]["begin"] = Effect.fn("CopyStart.begin")(function* ({
    threadId,
    copy,
    snapshot,
  }) {
    if (snapshot !== undefined) yield* git.startFrom(copy, snapshot);
    const root = yield* git.rootOf(copy);
    const start = yield* git.treeOfCommit(root, snapshot ?? (yield* git.headOf(root)));
    yield* saveStart(git, store, threadId, copy, start);
  });
  return CopyStart.of({
    present,
    headOf: git.parentOf,
    begin,
    again: Effect.fn("CopyStart.again")(
      function* ({ threadId, copy, folder }) {
        const [known, added] = [yield* store.copy(threadId), yield* store.latestAdded(threadId)];
        if (known !== null || added === null) {
          yield* saveStart(git, store, threadId, copy, yield* branchStart(git, copy, folder));
          return;
        }
        const { commit } = yield* present(folder, threadId);
        yield* begin({ threadId, copy, snapshot: commit });
      },
      Effect.catch((error) => Effect.logWarning("A copy came back without its start", error)),
    ),
  });
});

export const layer = Layer.effect(CopyStart, make);
