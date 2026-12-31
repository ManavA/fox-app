import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HomeFailure } from "@t3tools/contracts/home";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";

import { refOf } from "../home/copyStart.ts";
import { makeHomeGit } from "../home/homeGit.ts";

export const raceFailure = (error: HomeFailure) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail });

export const makeRaceGit = Effect.gen(function* () {
  const git = yield* makeHomeGit;
  const treeOf = (cwd: string) => git.treeOf(cwd).pipe(Effect.mapError(raceFailure));

  /** Where every racer starts: the folder's present files, whatever is committed of them. */
  const start = (cwd: string, lead: ThreadId, swarmId: string) =>
    git.present(cwd, refOf(lead, `race-${Base64Url.encode(swarmId)}`)).pipe(
      Effect.map(({ commit }) => commit),
      Effect.mapError(raceFailure),
    );

  const snapshot = Effect.fn("RaceGit.snapshot")(function* (cwd: string, base: string) {
    const root = yield* git.rootOf(cwd);
    const tree = yield* git.treeOf(cwd);
    return { tree, ...(yield* git.measure(root, yield* git.treeOfCommit(root, base), tree)) };
  }, Effect.mapError(raceFailure));

  const hasDiscardableWork = Effect.fn("RaceGit.hasDiscardableWork")(function* (
    cwd: string,
    base: string,
  ) {
    const root = yield* git.rootOf(cwd);
    return (
      (yield* git.withWork(cwd)).length > 0 ||
      (yield* git.hasIgnored(root)) ||
      (yield* git.treeOf(cwd)) !== (yield* git.treeOfCommit(root, base))
    );
  }, Effect.mapError(raceFailure));

  return {
    rootOf: (cwd: string) => git.rootOf(cwd).pipe(Effect.mapError(raceFailure)),
    treeOf,
    treeOfCommit: (cwd: string, commit: string) =>
      git.treeOfCommit(cwd, commit).pipe(Effect.mapError(raceFailure)),
    start,
    snapshot,
    hasDiscardableWork,
  };
});
