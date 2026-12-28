import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type SavedSkill,
  type SavedSkillDraft,
  SavedSkillError,
  type SavedSkillRemoveInput,
  type SavedSkillSaveInput,
  type SavedSkillSaveResult,
  type SavedSkillText,
  SAVED_SKILL_NAME_PATTERN,
} from "@t3tools/contracts/savedSkills";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { scrubPersonalText } from "@t3tools/shared/telemetryScrub";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { moveToTrash } from "./moveToTrash.ts";
import {
  agentHasSkill,
  listSavedSkills,
  readSavedSkill,
  savedSkillFolder,
  writeSavedSkill,
} from "./savedSkillFiles.ts";
import { skillConversation } from "./skillConversation.ts";

export class SavedSkills extends Context.Service<
  SavedSkills,
  {
    readonly list: Effect.Effect<ReadonlyArray<SavedSkill>, SavedSkillError>;
    /** Has the chat's own agent describe its work. Writes nothing. */
    readonly draft: (threadId: ThreadId) => Effect.Effect<SavedSkillDraft, SavedSkillError>;
    readonly save: (
      input: SavedSkillSaveInput,
    ) => Effect.Effect<SavedSkillSaveResult, SavedSkillError>;
    readonly remove: (input: SavedSkillRemoveInput) => Effect.Effect<void, SavedSkillError>;
    readonly replaceExisting: (
      projectId: ProjectId,
      before: SavedSkillText,
      after: SavedSkillText,
    ) => Effect.Effect<boolean, SavedSkillError>;
  }
>()("t3/savedSkills/SavedSkills") {}

/** The name a model proposed, as every agent accepts it. */
const toSkillName = (name: string) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .slice(0, 64)
    .replaceAll(/^-+|-+$/gu, "");

const sameText = (left: SavedSkillDraft, right: SavedSkillDraft) =>
  left.description === right.description && left.instructions === right.instructions;

const filesError = (cause: unknown) => new SavedSkillError({ reason: "files", cause });

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const home = yield* HostProcess.HomeDirectory;
  const host = Context.mergeAll(
    yield* Effect.context<FileSystem.FileSystem | Path.Path | ProcessRunner.ProcessRunner>(),
    Context.make(HostProcess.HomeDirectory, home),
    Context.make(HostProcess.Environment, yield* HostProcess.Environment),
    Context.make(HostProcess.Platform, yield* HostProcess.Platform),
  );
  // Two windows must not both find a name free.
  const writing = yield* Semaphore.make(1);

  const list = listSavedSkills(stateDir).pipe(Effect.provide(host), Effect.mapError(filesError));

  const draft = Effect.fn("SavedSkills.draft")(function* (threadId: ThreadId) {
    const { projection } = yield* threads
      .getThreadSnapshot(threadId)
      .pipe(Effect.mapError((cause) => new SavedSkillError({ reason: "chat-unreadable", cause })));
    const { thread } = projection;
    const items = projection.visibleTurnItems.map(({ item }) => item);
    if (!items.some((item) => item.type === "assistant_message")) {
      return yield* new SavedSkillError({ reason: "nothing-to-save" });
    }
    const project = yield* projects
      .getById(thread.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const saved = (yield* list).filter(
      ({ projectId }) => projectId === null || projectId === thread.projectId,
    );
    const written = yield* textGeneration
      .generateSkillDraft({
        cwd: thread.worktreePath ?? Option.getOrUndefined(project)?.workspaceRoot ?? stateDir,
        conversation: skillConversation(items, home),
        savedSkills: saved.map(({ name, description }) => `${name}: ${description}`).join("\n"),
        modelSelection: thread.modelSelection,
      })
      .pipe(
        Effect.mapError(
          (cause) => new SavedSkillError({ reason: "agent-failed", detail: cause.message, cause }),
        ),
      );
    const instructions = scrubPersonalText(written.instructions.replaceAll(home, "~")).trim();
    if (instructions === "") return yield* new SavedSkillError({ reason: "nothing-to-save" });
    return {
      name: toSkillName(written.name),
      description: scrubPersonalText(written.description.replaceAll(home, "~")).trim(),
      instructions,
    };
  });

  const save = Effect.fn("SavedSkills.save")(
    function* ({ projectId, skill, replaces }: SavedSkillSaveInput) {
      const current = yield* readSavedSkill(stateDir, projectId, skill.name);
      if (current !== undefined && (replaces === null || !sameText(current, replaces))) {
        return { _tag: "Exists", current } satisfies SavedSkillSaveResult;
      }
      if (current === undefined) {
        const namesake = (yield* listSavedSkills(stateDir)).find(
          (other) =>
            other.name === skill.name && (projectId === null) !== (other.projectId === null),
        );
        if (namesake !== undefined) {
          const by = namesake.projectId === null ? "all-projects" : "project";
          return { _tag: "NameTaken", by } satisfies SavedSkillSaveResult;
        }
        const project = projectId === null ? Option.none() : yield* projects.getById(projectId);
        const roots = Option.isSome(project) ? [project.value.workspaceRoot] : [];
        if (yield* agentHasSkill(skill.name, roots)) {
          return { _tag: "NameTaken", by: "agent" } satisfies SavedSkillSaveResult;
        }
      }
      yield* writeSavedSkill(stateDir, projectId, skill);
      return { _tag: "Saved" } satisfies SavedSkillSaveResult;
    },
    Effect.provide(host),
    Effect.mapError(filesError),
    writing.withPermits(1),
  );

  const remove = Effect.fn("SavedSkills.remove")(
    function* ({ projectId, name }: SavedSkillRemoveInput) {
      if ((yield* readSavedSkill(stateDir, projectId, name)) === undefined) return;
      yield* moveToTrash(path.join(savedSkillFolder(path, stateDir, projectId), "skills", name));
    },
    Effect.provide(host),
    Effect.mapError(filesError),
    writing.withPermits(1),
  );

  const replaceExisting = Effect.fn("SavedSkills.replaceExisting")(
    function* (projectId: ProjectId, before: SavedSkillText, after: SavedSkillText) {
      if (before.name !== after.name || !SAVED_SKILL_NAME_PATTERN.test(before.name)) return false;
      const current = yield* readSavedSkill(stateDir, projectId, before.name);
      if (current === undefined || !sameText(current, before)) return false;
      yield* writeSavedSkill(stateDir, projectId, after);
      return true;
    },
    Effect.provide(host),
    Effect.mapError(filesError),
    writing.withPermits(1),
  );

  return SavedSkills.of({ list, draft, save, remove, replaceExisting });
});

export const layer = Layer.effect(SavedSkills, make);
