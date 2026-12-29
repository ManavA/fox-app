import * as HostProcess from "@t3tools/shared/HostProcess";
import { SavedSkillError } from "@t3tools/contracts/savedSkills";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeImprovementWorktrees } from "./improvementWorktree.ts";
import { makeTrialTools } from "./trialTools.ts";
import { makeWorkTasks } from "./workTasks.ts";

/** Counts a project's tasks in a private temporary folder, without Fox's own data. */
export const findWorkTasks = Effect.fn("learning.findWorkTasks")(function* (
  folder: string,
  wanted: number,
  source: "past" | "made-up" | "both",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux" && platform !== "darwin") {
    return yield* new SavedSkillError({ reason: "files", cause: "Unsupported trial platform." });
  }
  const state = yield* fs.makeTempDirectoryScoped({ prefix: "fox-learning-" });
  const worktrees = yield* makeImprovementWorktrees(state);
  const work = yield* makeWorkTasks(platform, worktrees, yield* makeTrialTools(platform));
  const root = path.resolve(folder);
  return {
    past: source === "made-up" ? undefined : yield* work.pastTasks(root, wanted),
    madeUp: source === "past" ? undefined : yield* work.madeUpTasks(root, wanted),
  };
}, Effect.scoped);
