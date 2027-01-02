import { CommandId, MessageId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  type HomeAddInput,
  type HomeAdded,
  type HomeChatChanges,
  type HomeChatChangesInput,
  type HomeChatFile,
  HomeFailure,
  type HomeFolder,
  type HomeKind,
  type HomeRemoveCopyInput,
  type HomeStatus,
  type HomeUndoInput,
} from "@t3tools/contracts/home";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import {
  turnStartRefs,
  checkpointRefForScopeOrdinal,
} from "../orchestration-v2/CheckpointService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as LocalFiles from "../git/localFiles.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { CHECKPOINT_DIFF_MAX_OUTPUT_BYTES } from "../vcs/VcsDriver.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { withWorkspaceLeases } from "../workspace/workspaceLease.ts";
import { type ChatRef, ownFiles, type TurnPeer } from "./chatChanges.ts";
import { failClash, makeHomeGit } from "./homeGit.ts";
import { branchStart, refOf, saveStart } from "./copyStart.ts";
import { type HomeCopy, type HomeRow, makeHomeStore, type PeerRun } from "./homeStore.ts";

export interface BringInput {
  readonly threadId: ThreadId;
  readonly folder: string;
  /** The copy that holds the result. Null when only Git still keeps it. */
  readonly copy: string | null;
  readonly base: string;
  readonly result: string;
  readonly kind: HomeKind;
  readonly message: string;
}

export class ResultHome extends Context.Service<
  ResultHome,
  {
    readonly status: (threadId: ThreadId) => Effect.Effect<HomeStatus, HomeFailure>;
    readonly add: (input: HomeAddInput) => Effect.Effect<HomeStatus, HomeFailure>;
    readonly undo: (input: HomeUndoInput) => Effect.Effect<HomeStatus, HomeFailure>;
    /** Puts the project's present files into the copy and asks its agent to settle the rest. */
    readonly fit: (threadId: ThreadId) => Effect.Effect<HomeStatus, HomeFailure>;
    readonly removeCopy: (input: HomeRemoveCopyInput) => Effect.Effect<HomeStatus, HomeFailure>;
    readonly folder: (projectId: ProjectId) => Effect.Effect<HomeFolder, HomeFailure>;
    /** For a new copy that holds the files of an earlier step: its result also has what came before. */
    readonly continueFrom: (input: {
      readonly source: ThreadId;
      readonly threadId: ThreadId;
      readonly copy: string;
      readonly files: string;
    }) => Effect.Effect<void, HomeFailure>;
    readonly chatChanges: (
      input: HomeChatChangesInput,
    ) => Effect.Effect<HomeChatChanges, HomeFailure>;
    /** The one way a result gets into a folder. The caller holds the leases of both folders. */
    readonly bring: (input: BringInput) => Effect.Effect<HomeRow, HomeFailure>;
    /** The way back of `bring`, under the same leases. Refuses when no copy has the result. */
    readonly takeBack: (id: string) => Effect.Effect<void, HomeFailure>;
    readonly canTakeBack: (id: string) => Effect.Effect<boolean, HomeFailure>;
    readonly isAdded: (id: string) => Effect.Effect<boolean, HomeFailure>;
  }
>()("t3/home/ResultHome") {}

const fail = (code: HomeFailure["code"], detail: string) => new HomeFailure({ code, detail });
const failed = (detail: string) => () => fail("git", detail);

/** Turns of other chats that are looked at when a turn of this chat has no snapshot. */
const MOST_PEERS = 100;

const NOTHING: HomeStatus = {
  state: "none",
  files: 0,
  lines: 0,
  clashes: [],
  leftOut: [],
  commitBlock: null,
  added: null,
  target: null,
  copyExists: false,
};

const list = (files: ReadonlyArray<string>) =>
  files
    .slice(0, 40)
    .map((file) => `- ${file}`)
    .join("\n") + (files.length > 40 ? `\n- and ${files.length - 40} more` : "");

export const fitMessage = (input: {
  readonly marked: ReadonlyArray<string>;
  readonly settled: ReadonlyArray<string>;
  readonly present: ReadonlyArray<string>;
}) =>
  [
    "The project moved on while you worked. Its present files are now in your folder, together with your changes. Make both fit.",
    input.marked.length === 0
      ? null
      : `These files hold both versions between Git's conflict marks. The first part is yours, the second is the project's. Keep the purpose of both and remove every mark:\n${list(input.marked)}`,
    input.settled.length === 0
      ? null
      : `These files changed on both sides and have no marks, because one side deleted, replaced or moved them. Decide what they should hold:\n${list(input.settled)}`,
    input.present.length === 0
      ? null
      : `The project already has something else at these paths, which Git ignores there. Use other paths:\n${list(input.present)}`,
    "Work only in your folder, do not commit, and run the checks that fit the change.",
  ]
    .filter((part) => part !== null)
    .join("\n\n");

const make = Effect.gen(function* () {
  const git = yield* makeHomeGit;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const store = yield* makeHomeStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = yield* Semaphore.make(1);

  const stored = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((error) => Effect.logWarning("Could not read the home store", error)),
      Effect.mapError(failed("Fox could not read its own records.")),
    );
  const shellOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.mapError(failed("This chat was not found.")));
  const openShell = Effect.fnUntraced(function* (threadId: ThreadId) {
    yield* recovered;
    const shell = yield* shellOf(threadId);
    if (shell === null || shell.deletedAt !== null)
      return yield* fail("no-copy", "This chat was not found.");
    return shell;
  });
  const folderOf = Effect.fnUntraced(function* (shell: OrchestrationV2ThreadShell) {
    if (shell.worktreePath !== null) return shell.worktreePath;
    const project = yield* projects
      .getById(shell.projectId)
      .pipe(Effect.mapError(failed("The project was not found.")));
    return Option.isNone(project)
      ? yield* fail("no-repository", "The project was not found.")
      : project.value.workspaceRoot;
  });
  /** A worker's result goes to the chat that asked for it, any other to the project folder. */
  const targetOf = Effect.fnUntraced(function* (shell: OrchestrationV2ThreadShell) {
    const parentId = shell.lineage.parentThreadId;
    if (shell.lineage.relationshipToParent === "subagent" && parentId !== null) {
      const parent = yield* shellOf(parentId);
      if (
        parent !== null &&
        parent.deletedAt === null &&
        parent.worktreePath !== null &&
        parent.worktreePath !== shell.worktreePath &&
        (yield* exists(parent.worktreePath))
      )
        return {
          folder: parent.worktreePath,
          chat: { threadId: parent.id, title: parent.title },
        };
    }
    return { folder: yield* folderOf({ ...shell, worktreePath: null }), chat: null };
  });
  const exists = (folder: string) => fs.exists(folder).pipe(Effect.orElseSucceed(() => false));

  const recover = Effect.fn("ResultHome.recover")(function* () {
    for (const row of yield* stored(store.open)) {
      const undoing = row.state === "undoing" && row.undo !== null;
      yield* git.recover(undoing ? row.undo! : row.operation).pipe(
        Effect.flatMap(({ finished, left }) =>
          Effect.gen(function* () {
            if (left.length > 0)
              yield* Effect.logWarning("Files changed after an addition stopped in the middle", {
                files: left.map((clash) => clash.path),
              });
            if (undoing) {
              yield* stored(store.settle(row.id, finished ? "undone" : "added"));
              if (finished) yield* moveBase(row, row.base);
            } else if (finished) {
              if (row.kind === "fit")
                yield* noteFit(
                  row,
                  yield* stored(store.copy(row.threadId)),
                  row.operation.files.map((file) => file.path),
                );
              else yield* moveBase(row, row.result);
              yield* stored(store.settle(row.id, "added"));
            } else {
              yield* stored(store.forget(row.id));
            }
          }),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Could not settle an addition that a stop cut short", {
            id: row.id,
            detail: error.detail,
          }),
        ),
      );
    }
  });
  const moveBase = Effect.fnUntraced(function* (row: HomeRow, base: string) {
    const copy = yield* stored(store.copy(row.threadId));
    if (copy === null) return;
    yield* git.keepTree(row.operation.root, base, refOf(row.threadId, "base"));
    yield* stored(store.saveCopy({ ...copy, base, fit: row.kind === "fit" ? copy.fit : null }));
  });

  /** The copy now holds the project's files, and these are the ones to settle. */
  const noteFit = Effect.fnUntraced(function* (
    row: HomeRow,
    copy: HomeCopy | null,
    fit: ReadonlyArray<string>,
  ) {
    if (copy === null) return;
    yield* git.keepTree(row.operation.root, row.base, refOf(row.threadId, "base"));
    yield* git.keepTree(row.operation.root, row.base, refOf(row.threadId, "start"));
    yield* stored(store.saveCopy({ ...copy, start: row.base, base: row.base, fit }));
  });

  /** What a stop left half done is settled before anything reads or changes a folder. */
  const recovered = yield* Effect.cached(
    recover().pipe(Effect.catch((error) => Effect.logWarning(error.detail))),
  );

  /** The copy's first files: noted at its start, else the first snapshot, else the last shared commit. */
  const copyOf = Effect.fn("ResultHome.copyOf")(function* (
    shell: OrchestrationV2ThreadShell,
    copy: string,
    folder: string,
  ) {
    const known = yield* stored(store.copy(shell.id));
    if (known !== null && known.worktreePath === copy) return known;
    const root = yield* git.rootOf(copy);
    const context = yield* threads
      .getCheckpointContext(shell.id)
      .pipe(Effect.orElseSucceed(() => null));
    const scope = context?.checkpointScopes.find(
      (candidate) => candidate.kind === "root_run" && candidate.cwd === copy,
    );
    const first =
      scope === undefined
        ? null
        : yield* checkpointRefForScopeOrdinal({ scopeId: scope.id, ordinalWithinScope: 0 }).pipe(
            Effect.provideService(Digest.Digest, digest),
            Effect.flatMap((ref) => git.treeOfCommit(root, ref)),
            Effect.orElseSucceed(() => null),
          );
    const start = first ?? (yield* branchStart(git, root, folder));
    return yield* saveStart(git, store, shell.id, copy, start);
  });
  const continueFrom: ResultHome["Service"]["continueFrom"] = Effect.fn("ResultHome.continueFrom")(
    function* ({ source, threadId, copy, files }) {
      const shell = yield* openShell(source);
      const root = yield* git.rootOf(copy);
      if (shell.worktreePath === null) {
        yield* saveStart(git, store, threadId, copy, yield* git.treeOfCommit(root, files));
        return;
      }
      const target = yield* targetOf(shell);
      const from = yield* copyOf(shell, shell.worktreePath, target.folder);
      yield* git.keepTree(root, from.start, refOf(threadId, "start"));
      yield* git.keepTree(root, from.base, refOf(threadId, "base"));
      yield* stored(store.saveCopy({ ...from, threadId, worktreePath: copy, fit: null }));
    },
  );
  const addedOf = (row: HomeRow | null): HomeAdded | null =>
    row === null || row.kind === "fit"
      ? null
      : {
          id: row.id,
          kind: row.kind,
          files: row.files,
          at: row.createdAt,
          ...(row.operation.head?.new ? { commit: row.operation.head.new } : {}),
          ...(row.hooksNotRun.length === 0 ? {} : { hooksNotRun: row.hooksNotRun }),
        };

  const localGit = Effect.provideContext(
    Context.make(GitVcsDriver.GitVcsDriver, driver).pipe(
      Context.add(FileSystem.FileSystem, fs),
      Context.add(Path.Path, path),
    ),
  );
  /** Ignored files that no tool makes again. */
  const onlyThere = (copy: string) =>
    git
      .rootOf(copy)
      .pipe(
        Effect.flatMap(LocalFiles.find),
        localGit,
        Effect.mapError(failed("Fox could not check the ignored files of this copy.")),
      );

  /** The last result, when it was taken back and Git still keeps its files. */
  const takenBack = Effect.fnUntraced(function* (threadId: ThreadId, copyExists: boolean) {
    const row = yield* stored(store.latest(threadId));
    if (row === null || row.state !== "undone") return null;
    if (copyExists && row.undo?.copyHeld === true) return null;
    return (yield* git.keeps(row.operation, refOf(threadId, row.id))) ? row : null;
  });

  const status: ResultHome["Service"]["status"] = Effect.fn("ResultHome.status")(
    function* (threadId) {
      const shell = yield* openShell(threadId);
      const copy = shell.worktreePath;
      if (copy === null) return NOTHING;
      const added = addedOf(yield* stored(store.latestAdded(threadId)));
      if (!(yield* exists(copy))) {
        const away = added === null ? yield* takenBack(threadId, false) : null;
        return away === null
          ? { ...NOTHING, state: added === null ? "none" : "added", added }
          : { ...NOTHING, state: "ready", files: away.files };
      }
      const target = yield* targetOf(shell);
      const known = yield* git
        .sameRepository(copy, target.folder)
        .pipe(Effect.orElseSucceed(() => false));
      if (!known || (yield* git.rootOf(copy)) === (yield* git.rootOf(target.folder)))
        return NOTHING;
      const start = yield* copyOf(shell, copy, target.folder);
      const [result, leftOut] = yield* Effect.all([git.treeOf(copy), git.withWork(copy)], {
        concurrency: 2,
      });
      const size = yield* git.measure(copy, start.base, result);
      const base: HomeStatus = {
        ...NOTHING,
        ...size,
        leftOut,
        added,
        target: target.chat,
        copyExists: true,
      };
      if (shell.activeRunId !== null)
        return { ...base, state: start.fit === null ? "working" : "fitting" };
      const marked = start.fit === null ? [] : yield* git.markedFiles(copy, start.fit);
      if (marked.length > 0)
        return {
          ...base,
          state: "clash",
          clashes: marked.map((file) => ({ path: file, reason: "lines" })),
        };
      const settledBase = Effect.gen(function* () {
        if (added === null) return { ...base, state: "empty" as const };
        return { ...base, state: "added" as const, ignored: yield* onlyThere(copy) };
      });
      if (start.base === result) {
        const away = added === null ? yield* takenBack(threadId, true) : null;
        return away === null ? yield* settledBase : { ...base, state: "ready", files: away.files };
      }
      const found = yield* git.preview({ cwd: target.folder, base: start.base, result });
      if (found.clashes.length === 0 && found.files === 0) return yield* settledBase;
      return {
        ...base,
        state: found.clashes.length > 0 ? "clash" : "ready",
        clashes: found.clashes,
        commitBlock: found.commit.block,
      };
    },
  );

  const newId = random.uuidV4().pipe(
    Effect.map((id) => `home-${id}`),
    Effect.orDie,
  );
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const bring: ResultHome["Service"]["bring"] = Effect.fn("ResultHome.bring")(
    function* (input) {
      yield* recovered;
      if (input.copy !== null && !(yield* git.sameRepository(input.copy, input.folder)))
        return yield* fail("no-repository", "The copy belongs to another repository.");
      const id = yield* newId;
      const operation = yield* git.prepareAdd({
        cwd: input.folder,
        base: input.base,
        result: input.result,
        kind: input.kind,
        message: input.message,
        refName: refOf(input.threadId, id),
      });
      const row = {
        id,
        threadId: input.threadId,
        kind: input.kind,
        base: input.base,
        result: input.result,
        files: operation.files.length,
        operation,
        hooksNotRun: input.kind === "commit" ? yield* git.commitHooks(operation.root) : [],
        createdAt: yield* now,
      };
      yield* stored(store.begin(row));
      yield* git
        .perform(operation)
        .pipe(Effect.onError(() => stored(store.forget(id)).pipe(Effect.ignore)));
      yield* stored(store.settle(id, "added"));
      if (input.copy !== null)
        yield* moveBase({ ...row, state: "added", undo: null }, input.result);
      return { ...row, state: "added" as const, undo: null };
    },
    (effect) => lock.withPermits(1)(Effect.uninterruptible(effect)),
  );

  /** Whether the copy was made again from its branch after this result was added. */
  const cameBackWithout = Effect.fnUntraced(function* (
    shell: OrchestrationV2ThreadShell,
    copy: string,
    row: HomeRow,
  ) {
    const known = yield* stored(store.copy(shell.id));
    if (known === null || known.base === row.result) return false;
    const project = yield* folderOf({ ...shell, worktreePath: null });
    return known.base === (yield* branchStart(git, copy, project));
  });

  /** Whether the chat's own copy still has this result. */
  const copyHolds = Effect.fnUntraced(function* (row: HomeRow) {
    const shell = yield* shellOf(row.threadId);
    const copy = shell?.worktreePath ?? null;
    return (
      shell !== null &&
      shell.deletedAt === null &&
      copy !== null &&
      (yield* exists(copy)) &&
      !(yield* cameBackWithout(shell, copy, row))
    );
  });

  const takeOut = Effect.fn("ResultHome.takeOut")(
    function* (id: string, from: "copy" | "anywhere") {
      yield* recovered;
      const row = yield* stored(store.operation(id));
      if (row === null || row.state !== "added")
        return yield* fail("not-added", "This result is not in the folder.");
      const held = yield* copyHolds(row);
      if (!held && (from === "copy" || !(yield* git.keeps(row.operation, refOf(row.threadId, id)))))
        return yield* fail(
          "no-copy",
          "The copy was removed, so this is the only place with the result.",
        );
      const undo = yield* git.prepareUndo({
        operation: row.operation,
        message: "Take back a result",
        refName: refOf(row.threadId, `${id}-undo`),
      });
      yield* stored(store.beginUndo(id, { ...undo, copyHeld: held }));
      yield* git
        .perform(undo)
        .pipe(Effect.onError(() => stored(store.settle(id, "added")).pipe(Effect.ignore)));
      yield* stored(store.settle(id, "undone"));
      if (held) yield* moveBase(row, row.base);
    },
    (effect) => lock.withPermits(1)(Effect.uninterruptible(effect)),
  );

  const ready = Effect.fnUntraced(function* (threadId: ThreadId) {
    const shell = yield* openShell(threadId);
    const copy = shell.worktreePath;
    if (copy === null || !(yield* exists(copy)))
      return yield* fail("no-copy", "This chat has no copy of its own.");
    if (shell.activeRunId !== null)
      return yield* fail("busy", "Wait until this chat has finished.");
    const target = yield* targetOf(shell);
    return { shell, copy, target, start: yield* copyOf(shell, copy, target.folder) };
  });

  /** A result that was taken back and that the chat's copy does not have. */
  const putBackOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    const shell = yield* openShell(threadId);
    const copy = shell.worktreePath;
    const copyExists = copy !== null && (yield* exists(copy));
    const row = shell.activeRunId === null ? yield* takenBack(threadId, copyExists) : null;
    if (row === null) return null;
    if (copyExists) {
      const { base } = yield* copyOf(
        shell,
        copy,
        yield* folderOf({ ...shell, worktreePath: null }),
      );
      if (base !== (yield* git.treeOf(copy))) return null;
    }
    return { shell, row };
  });

  const add: ResultHome["Service"]["add"] = Effect.fn("ResultHome.add")(function* (input) {
    const away = yield* putBackOf(input.threadId);
    if (away !== null) {
      const { folder } = yield* targetOf(away.shell);
      yield* withWorkspaceLeases(
        [folder],
        bring({
          threadId: input.threadId,
          folder,
          copy: null,
          base: away.row.operation.from,
          result: away.row.operation.to,
          kind: input.kind,
          message: input.message ?? away.shell.title,
        }),
      );
      return yield* status(input.threadId);
    }
    const { shell, copy, target, start } = yield* ready(input.threadId);
    yield* withWorkspaceLeases(
      [copy, target.folder],
      Effect.gen(function* () {
        if (start.fit !== null) {
          const marked = yield* git.markedFiles(copy, start.fit);
          if (marked.length > 0)
            return yield* failClash(marked.map((file) => ({ path: file, reason: "lines" })));
        }
        yield* bring({
          threadId: shell.id,
          folder: target.folder,
          copy,
          base: start.base,
          result: yield* git.treeOf(copy),
          kind: input.kind,
          message: input.message ?? shell.title,
        });
      }),
    );
    return yield* status(input.threadId);
  });

  const undo: ResultHome["Service"]["undo"] = Effect.fn("ResultHome.undo")(function* (input) {
    const row = yield* stored(store.operation(input.id));
    if (row === null || row.threadId !== input.threadId)
      return yield* fail("not-added", "This result is not in the folder.");
    yield* withWorkspaceLeases([row.operation.root], takeOut(input.id, "anywhere"));
    return yield* status(input.threadId);
  });

  const fit: ResultHome["Service"]["fit"] = Effect.fn("ResultHome.fit")(function* (threadId) {
    const { shell, copy, target, start } = yield* ready(threadId);
    const id = yield* newId;
    yield* withWorkspaceLeases(
      [copy, target.folder],
      Effect.gen(function* () {
        const marked = start.fit === null ? [] : yield* git.markedFiles(copy, start.fit);
        let message: string;
        let row: HomeRow | null = null;
        if (marked.length > 0) {
          message = fitMessage({ marked, settled: [], present: [] });
        } else {
          const found = yield* git.preview({
            cwd: target.folder,
            base: start.base,
            result: yield* git.treeOf(copy),
          });
          if (found.clashes.length === 0) return;
          const nested = found.clashes.filter((clash) => clash.reason === "repository");
          if (nested.length > 0) return yield* failClash(nested);
          const project = yield* git.present(target.folder, refOf(threadId, "project"));
          const { operation, paths } = yield* git.prepareFit({
            copy,
            base: start.base,
            project: project.tree,
            refName: refOf(threadId, id),
          });
          row = {
            id,
            threadId,
            kind: "fit",
            state: "adding",
            base: project.tree,
            result: operation.to,
            files: operation.files.length,
            operation,
            undo: null,
            hooksNotRun: [],
            createdAt: yield* now,
          };
          yield* stored(store.begin(row));
          yield* git
            .perform(operation)
            .pipe(Effect.onError(() => stored(store.forget(id)).pipe(Effect.ignore)));
          yield* noteFit(row, start, paths);
          yield* stored(store.settle(id, "added"));
          const open = yield* git.markedFiles(copy, paths);
          message = fitMessage({
            marked: open,
            settled: paths.filter((file) => !open.includes(file)),
            present: found.clashes.flatMap((clash) =>
              clash.reason === "present" ? [clash.path] : [],
            ),
          });
        }
        const added = row;
        yield* threads
          .sendToThread({
            projectId: shell.projectId,
            threadId,
            commandId: CommandId.make(`home:fit:${id}`),
            messageId: MessageId.make(`home:fit:${id}`),
            mode: "queue",
            requiredWorktreePath: copy,
            attachments: [],
            createdBy: "user",
            creationSource: "server",
            text: message,
          })
          .pipe(
            Effect.tapError(() =>
              added === null
                ? Effect.void
                : git
                    .takeBack(added.operation)
                    .pipe(
                      Effect.andThen(stored(store.forget(id))),
                      Effect.andThen(stored(store.saveCopy(start))),
                      Effect.ignore,
                    ),
            ),
            Effect.mapError(failed("The chat could not take the message.")),
          );
      }).pipe(Effect.uninterruptible),
    );
    return yield* status(threadId);
  });

  const removeCopy: ResultHome["Service"]["removeCopy"] = Effect.fn("ResultHome.removeCopy")(
    function* ({ threadId, seen: agreed }) {
      const { copy, shell, target } = yield* ready(threadId);
      const seen = yield* status(threadId);
      if ((seen.state !== "added" && seen.state !== "empty") || seen.leftOut.length > 0)
        return yield* fail("has-work", "The copy holds work that is not in the project.");
      const bindings = yield* projections
        .getThreadWorktreePaths({ includeArchived: true })
        .pipe(Effect.mapError(failed("Fox could not see who uses this copy.")));
      const users = yield* TaskFolders.findWorktreeThreadIds(bindings, copy).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
      );
      if (users.some((user) => user !== shell.id))
        return yield* fail("in-use", "Another chat works in this copy.");
      yield* withWorkspaceLeases(
        [copy],
        Effect.gen(function* () {
          const { files, count, revision } = yield* onlyThere(copy);
          if (count > 0 && revision !== agreed)
            return yield* fail(
              "has-work",
              `Git ignores these files, so they are only in the copy:\n${list(files)}`,
            );
          const hidden = yield* git
            .rootOf(copy)
            .pipe(
              Effect.flatMap(LocalFiles.hidesEdits),
              localGit,
              Effect.mapError(failed("Fox could not check the files of this copy.")),
            );
          if (hidden)
            return yield* fail("has-work", "Git was told to hide edits to some files of the copy.");
          yield* driver
            .removeWorktree({ cwd: target.folder, path: copy, force: true })
            .pipe(Effect.mapError((error) => fail("git", error.detail)));
        }),
      );
      yield* stored(store.forgetCopy(shell.id));
      return yield* status(threadId);
    },
  );

  const folder: ResultHome["Service"]["folder"] = Effect.fn("ResultHome.folder")(
    function* (projectId) {
      const project = yield* projects
        .getById(projectId)
        .pipe(Effect.mapError(failed("The project was not found.")));
      if (Option.isNone(project)) return yield* fail("no-repository", "The project was not found.");
      const root = project.value.workspaceRoot;
      const changedFiles = yield* git.countChanged(root).pipe(Effect.orElseSucceed(() => null));
      return {
        repository: changedFiles !== null,
        changedFiles: changedFiles ?? 0,
        workingChats: yield* stored(store.workingIn(projectId)),
      };
    },
  );

  interface Turn {
    readonly from: string;
    readonly to: string;
  }
  const treesOf = Effect.fnUntraced(function* (root: string, run: PeerRun) {
    if (run.scopeId === null) return null;
    const scopeId = run.scopeId as Parameters<typeof turnStartRefs>[0];
    const refs = yield* turnStartRefs(scopeId, run.ordinal).pipe(
      Effect.provideService(Digest.Digest, digest),
    );
    const end = yield* checkpointRefForScopeOrdinal({
      scopeId,
      ordinalWithinScope: run.ordinal,
    }).pipe(Effect.provideService(Digest.Digest, digest));
    const tree = (ref: string) =>
      git.treeOfCommit(root, ref).pipe(Effect.orElseSucceed(() => null));
    const from = (yield* tree(refs[0])) ?? (yield* tree(refs[1]));
    return { from, to: run.endedAt === null ? null : yield* tree(end) };
  });

  /** Ended turns never change, so what they did is worked out once. */
  const settled = new Map<
    string,
    { readonly turn: Turn; readonly own: ReadonlyMap<string, ReadonlyArray<ChatRef>> } | null
  >();

  const chatChanges: ResultHome["Service"]["chatChanges"] = Effect.fn("ResultHome.chatChanges")(
    function* (input) {
      const shell = yield* openShell(input.threadId);
      const cwd = yield* folderOf(shell);
      const nothing: HomeChatChanges = { files: [], patch: "", truncated: false, known: true };
      if (!(yield* exists(cwd))) return nothing;
      const root = yield* git.rootOf(cwd);
      const runs = yield* stored(store.runsIn(shell.id, cwd));
      const own = runs.filter((run) => run.family);
      if (own.length === 0) return nothing;
      const alone = runs.length === own.length;
      const shared = new Map<string, Map<ThreadId, string>>();
      let from: string;
      let to: string;
      const open: PeerRun[] = [];
      let others: ReadonlyArray<string> = [];
      const evidence = () => (open.length === 0 ? { known: true } : { known: false, others });
      if (shell.worktreePath !== null && alone) {
        const target = yield* targetOf(shell);
        from = (yield* copyOf(shell, cwd, target.folder)).start;
        to = yield* git.treeOf(cwd);
      } else {
        const relative = (file: string) => {
          const full = path.resolve(cwd, file);
          return isWithinRoot(path, full, root)
            ? path.relative(root, full).split(path.sep).join("/")
            : null;
        };
        const editsOf = Effect.fnUntraced(function* (run: PeerRun) {
          const found = yield* stored(store.editsOf(run.runId));
          return {
            commands: found.commands,
            edits: new Set([...found.paths].flatMap((file) => relative(file) ?? [])),
          };
        });
        const pathsBetween = (left: string | null, right: string | null) =>
          left === null || right === null
            ? Effect.succeed<ReadonlySet<string>>(new Set())
            : git
                .changesBetween(root, left, right)
                .pipe(Effect.map((changes) => new Set(changes.map((change) => change.path))));
        const seen = new Set<string>();
        let first: string | null = null;
        let sum: string | null = null;
        for (const run of own) {
          let done = settled.get(run.runId);
          if (done === undefined) {
            const trees = yield* treesOf(root, run);
            if (trees === null || trees.from === null) {
              open.push(run);
              continue;
            }
            const end = run.endedAt === null ? yield* git.treeOf(root) : trees.to;
            if (end === null) {
              open.push(run);
              continue;
            }
            const turn: Turn = { from: trees.from, to: end };
            const during = runs.filter(
              (peer) =>
                !peer.family &&
                peer.startedAt <= (run.endedAt ?? "9999") &&
                (peer.endedAt ?? "9999") >= run.startedAt,
            );
            const changed = [...(yield* pathsBetween(turn.from, turn.to))];
            const mine = yield* editsOf(run);
            const helpers = own.filter(
              (helper) =>
                helper.runId !== run.runId &&
                helper.startedAt <= (run.endedAt ?? "9999") &&
                (helper.endedAt ?? "9999") >= run.startedAt,
            );
            for (const helper of helpers) {
              const theirs = yield* editsOf(helper);
              for (const file of theirs.edits) mine.edits.add(file);
              mine.commands ||= theirs.commands;
            }
            const peers: TurnPeer[] = [];
            if (changed.length > 0) {
              for (const peer of during) {
                const peerTrees = yield* treesOf(root, peer);
                const outside = new Set<string>();
                if (peer.startedAt > run.startedAt) {
                  for (const file of yield* pathsBetween(turn.from, peerTrees?.from ?? null))
                    outside.add(file);
                }
                if (peer.endedAt !== null && (run.endedAt === null || peer.endedAt < run.endedAt)) {
                  for (const file of yield* pathsBetween(peerTrees?.to ?? null, turn.to))
                    outside.add(file);
                }
                peers.push({
                  threadId: peer.threadId,
                  title: peer.title,
                  ...(yield* editsOf(peer)),
                  changed:
                    peerTrees?.from == null || peerTrees.to === null
                      ? null
                      : yield* pathsBetween(peerTrees.from, peerTrees.to),
                  // With a third chat in the folder, that time does not name one of them.
                  outside: during.length === 1 ? outside : new Set(),
                });
              }
              for (const row of yield* stored(
                store.addedDuring(run.startedAt, run.endedAt ?? "9999"),
              )) {
                if (row.threadId === shell.id || row.operation.root !== root) continue;
                const files = new Set(row.operation.files.map((file) => file.path));
                peers.push({
                  threadId: row.threadId,
                  title: row.title,
                  edits: files,
                  commands: false,
                  changed: files,
                  outside: new Set(),
                });
              }
            }
            done = { turn, own: ownFiles({ changed, ...mine, peers }) };
            if (run.endedAt !== null && during.every((peer) => peer.endedAt !== null)) {
              if (settled.size > 2000) settled.clear();
              settled.set(run.runId, done);
            }
          }
          if (done === null || done.own.size === 0) continue;
          for (const [file, chats] of done.own) {
            const all = shared.get(file) ?? new Map<ThreadId, string>();
            for (const chat of chats) all.set(chat.threadId, chat.title);
            shared.set(file, all);
          }
          // A file others changed before this chat first touched it starts from there.
          const fresh = [...done.own.keys()].filter((file) => !seen.has(file));
          for (const file of fresh) seen.add(file);
          first = yield* git.withPaths(root, first ?? done.turn.from, done.turn.from, fresh);
          sum = yield* git.addPart({
            root,
            onto: yield* git.withPaths(root, sum ?? done.turn.from, done.turn.from, fresh),
            from: done.turn.from,
            to: done.turn.to,
            paths: [...done.own.keys()],
          });
        }
        if (open.length > 0) {
          const taken = new Set<string>();
          const now = yield* git.treeOf(root);
          const peers = (yield* stored(store.runsIn(shell.id, cwd, true))).filter(
            (run) => !run.family,
          );
          for (const peer of peers.slice(-MOST_PEERS)) {
            const { edits } = yield* editsOf(peer);
            const trees = yield* treesOf(root, peer);
            if (trees?.to == null) {
              for (const file of edits) taken.add(file);
              continue;
            }
            const alone = open.every(
              (run) =>
                run.startedAt > (peer.endedAt ?? "9999") ||
                (run.endedAt ?? "9999") < peer.startedAt,
            );
            const wrote = alone ? yield* pathsBetween(trees.from, trees.to) : new Set<string>();
            const changedSince = yield* pathsBetween(trees.to, now);
            for (const file of [...edits, ...wrote]) if (!changedSince.has(file)) taken.add(file);
          }
          for (const run of open)
            for (const file of (yield* editsOf(run)).edits) taken.delete(file);
          for (const file of shared.keys()) taken.delete(file);
          others = [...taken].toSorted();
        }
        if (first === null || sum === null) return { ...nothing, ...evidence() };
        from = first;
        to = sum;
      }
      const present = yield* git.differFromNow(root, from, to);
      const files = (yield* git.numstat(root, from, to))
        .filter((file) => present.has(file.path))
        .map((file): HomeChatFile => ({
          ...file,
          sharedWith: [...(shared.get(file.path) ?? [])].map(([threadId, title]) => ({
            threadId,
            title,
          })),
        }));
      if (input.patch !== true || files.length === 0)
        return { files, patch: "", truncated: false, ...evidence() };
      const { patch, truncated } = yield* git.patch({
        root,
        from,
        to,
        paths: files.flatMap((file) =>
          file.previousPath === undefined ? [file.path] : [file.previousPath, file.path],
        ),
        ignoreWhitespace: input.ignoreWhitespace ?? false,
        maxBytes: CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
      });
      return { files, patch, truncated, ...evidence() };
    },
  );

  yield* forkParked(recovered);

  return ResultHome.of({
    status,
    add,
    undo,
    fit,
    removeCopy,
    folder,
    continueFrom,
    chatChanges,
    bring,
    takeBack: Effect.fn("ResultHome.takeBack")((id) => takeOut(id, "copy")),
    canTakeBack: Effect.fn("ResultHome.canTakeBack")(function* (id) {
      const row = yield* stored(store.operation(id));
      return row?.state === "added" && (yield* copyHolds(row));
    }),
    isAdded: Effect.fn("ResultHome.isAdded")(function* (id) {
      return (yield* stored(store.operation(id)))?.state === "added";
    }),
  });
});

export const layer = Layer.effect(ResultHome, make);
