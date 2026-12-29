import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { makeImprovementWorktrees } from "./improvementWorktree.ts";
import { type CaseGap, makeTrialCases, readChatCases, type TrialCase } from "./trialCases.ts";
import { makeTrialTools } from "./trialTools.ts";

/**
 * Counts the usable tasks in past chats. It runs the projects' own checks in the trial sandbox,
 * without network, and starts no model. It writes only to a temporary folder.
 */
export const countTrialCases = Effect.fn("SkillImprovement.countCases")(function* (
  workspaceRoot: string | undefined,
) {
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux" && platform !== "darwin") return [];
  const fs = yield* FileSystem.FileSystem;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* (yield* ProjectStore.ProjectStoreV2).list(
    workspaceRoot === undefined ? {} : { workspaceRoots: [workspaceRoot] },
  );
  // Not Fox's own folder: starting there would delete the trials of a running server.
  const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "fox-learning-" });
  const worktrees = yield* makeImprovementWorktrees(temporary);
  const cases = yield* makeTrialCases(platform, worktrees, yield* makeTrialTools(platform));
  return yield* Effect.forEach(projects, (project) =>
    Effect.gen(function* () {
      const found = yield* readChatCases(store, project.projectId, project.workspaceRoot);
      const proved: TrialCase[] = [];
      const gaps: Partial<Record<CaseGap, number>> = {};
      for (const task of found) {
        const result = typeof task === "string" ? task : yield* cases.prove(task, proved);
        if (typeof result === "string") gaps[result] = (gaps[result] ?? 0) + 1;
        else proved.push(result);
      }
      return {
        project: project.title,
        chats: found.length,
        failed: proved.filter(({ kind }) => kind === "failed").length,
        worked: proved.filter(({ kind }) => kind === "worked").length,
        gaps,
      };
    }),
  );
}, Effect.scoped);
