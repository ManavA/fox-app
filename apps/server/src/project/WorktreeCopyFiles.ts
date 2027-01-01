/** Asks once whether new folder copies need the project's ignored files, and carries out the answer. */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorktreeSetupCopyFilesError,
  type WorktreeSetupCopyFilesInput,
  type WorktreeSetupCopyFilesResult,
} from "@t3tools/contracts/worktreeSetup";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { addToList, copyIncluded, COPY_LARGE_KEY, findOffer } from "../vcs/worktreeInclude.ts";
import * as WorktreeSetupTracker from "./WorktreeSetupTracker.ts";

const ANSWERED_KEY = "t3.copyOfferAnswered";

export class WorktreeCopyFiles extends Context.Service<
  WorktreeCopyFiles,
  {
    /** After a failed start. Does nothing once the project has an answer. */
    readonly offer: (threadId: ThreadId) => Effect.Effect<void>;
    readonly answer: (
      input: WorktreeSetupCopyFilesInput,
    ) => Effect.Effect<WorktreeSetupCopyFilesResult, WorktreeSetupCopyFilesError>;
  }
>()("t3/project/WorktreeCopyFiles") {}

const make = Effect.gen(function* () {
  const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const driver = yield* GitVcsDriver.GitVcsDriver;

  const place = Effect.fn("WorktreeCopyFiles.place")(function* (threadId: ThreadId) {
    const projectRoot = yield* tracker.projectRoot(threadId);
    if (projectRoot === null) return null;
    const run = (
      cwd: string,
      args: ReadonlyArray<string>,
      stdin?: string,
      allowNonZeroExit = args[0] === "check-ignore",
    ) =>
      driver
        .execute({
          operation: "WorktreeCopyFiles",
          cwd,
          args,
          allowNonZeroExit,
          maxOutputBytes: 4 * 1024 * 1024,
          ...(stdin === undefined ? {} : { stdin }),
        })
        .pipe(Effect.map(({ stdout }) => stdout));
    const top = (yield* run(projectRoot, ["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
    const prefix = yield* run(projectRoot, ["rev-parse", "--show-prefix"]);
    return {
      projectRoot,
      top,
      folder: prefix.replace(/\/?\n$/, ""),
      git: (args: ReadonlyArray<string>, stdin?: string) => run(top, args, stdin),
      config: (args: ReadonlyArray<string>) =>
        run(top, ["config", "--local", ...args], undefined, true),
    };
  });

  return WorktreeCopyFiles.of({
    offer: Effect.fn("WorktreeCopyFiles.offer")(
      function* (threadId) {
        const at = yield* place(threadId);
        if (at === null || (yield* at.config(["--get", ANSWERED_KEY])).trim() !== "") return;
        const files = yield* findOffer(at);
        if (files.length === 0) return;
        yield* tracker.update(threadId, (snapshot) => ({ ...snapshot, copyOffer: files }));
      },
      Effect.catch((cause) =>
        Effect.logWarning("could not look for files a folder copy needs", { cause }),
      ),
    ),
    answer: Effect.fn("WorktreeCopyFiles.answer")(function* ({ threadId, ...asked }) {
      const snapshot = yield* tracker.get(threadId);
      const offered = new Set(snapshot?.copyOffer?.map(({ path }) => path));
      const large = new Set(
        snapshot?.leftOutFiles?.filter(({ bytes }) => bytes !== null).map(({ path }) => path),
      );
      // Only what this copy's own question named.
      const files = asked.files.filter((file) => offered.has(file));
      const folders = asked.folders.filter((folder) => large.has(folder));
      return yield* Effect.gen(function* () {
        const at = yield* place(threadId);
        if (
          snapshot === null ||
          at === null ||
          files.length + folders.length < asked.files.length + asked.folders.length
        )
          return yield* new WorktreeSetupCopyFilesError({ reason: "gone" });
        const below = at.folder === "" ? 0 : at.folder.length + 1;
        if (files.length > 0)
          yield* addToList(
            at.projectRoot,
            files.map((file) => file.slice(below)),
          );
        for (const folder of folders) yield* at.config(["--add", COPY_LARGE_KEY, folder]);
        if (offered.size > 0 && asked.folders.length === 0)
          yield* at.config([ANSWERED_KEY, "true"]);
        const { copied } =
          snapshot.worktreePath === null || files.length + folders.length === 0
            ? { copied: 0 }
            : yield* copyIncluded({
                top: at.top,
                copy: snapshot.worktreePath,
                entries: [...files, ...folders],
                allowedLarge: new Set(folders),
              });
        yield* tracker.update(threadId, ({ copyOffer, ...current }) => ({
          ...current,
          ...(copyOffer && asked.folders.length > 0 ? { copyOffer } : {}),
          copiedFiles: (current.copiedFiles ?? 0) + copied,
          leftOutFiles: (current.leftOutFiles ?? []).filter(({ path }) => !folders.includes(path)),
        }));
        return { copied };
      }).pipe(
        Effect.catchTags({
          GitCommandError: () => new WorktreeSetupCopyFilesError({ reason: "failed" }),
          WorktreeIncludeError: () => new WorktreeSetupCopyFilesError({ reason: "failed" }),
        }),
      );
    }),
  });
});

export const layer = Layer.effect(WorktreeCopyFiles, make);
