import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type SavedSkill,
  type SavedSkillDraft,
  SavedSkillError,
  type SavedSkillRemoveInput,
  type SavedSkillSaveInput,
  type SavedSkillSaveResult,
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
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { moveToTrash } from "./moveToTrash.ts";
import {
  agentHasSkill,
  fromSkillFile,
  listSavedSkills,
  readSavedSkill,
  savedSkillEntry,
  savedSkillFolder,
  toSkillFile,
  writeSavedSkill,
} from "./savedSkillFiles.ts";
import type { SkillSnapshot } from "./SkillImprovement.ts";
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
    readonly readSnapshot: (
      projectId: ProjectId,
      name: string,
    ) => Effect.Effect<SkillSnapshot | undefined, SavedSkillError>;
    readonly replaceExisting: (
      projectId: ProjectId,
      before: SkillSnapshot,
      after: SkillSnapshot,
      canReplace?: () => boolean,
    ) => Effect.Effect<boolean | "canceled", SavedSkillError>;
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
  const providers = yield* ProviderRegistry.ProviderRegistry;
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

  yield* providers.setWorkspaceSkills((driver, cwd) =>
    Effect.gen(function* () {
      const skills = yield* list;
      if (skills.length === 0) return [];
      const project = yield* projects.projectIdOfWorkspace(cwd);
      return skills
        .filter(({ projectId }) => projectId === null || projectId === project)
        .map((skill) => savedSkillEntry(path, stateDir, driver, skill));
    }).pipe(Effect.orElseSucceed(() => [])),
  );

  const rescanComposers = Effect.fn("SavedSkills.rescanComposers")(function* (
    projectId: ProjectId | null,
  ) {
    const scanned = (yield* providers.getProviders).flatMap(({ workspaceSnapshots }) =>
      (workspaceSnapshots ?? []).map(({ cwd }) => cwd),
    );
    for (const cwd of new Set(scanned)) {
      if (projectId === null || (yield* projects.projectIdOfWorkspace(cwd)) === projectId) {
        yield* providers.rescanWorkspace(cwd);
      }
    }
  });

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
      yield* rescanComposers(projectId);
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
      yield* rescanComposers(projectId);
    },
    Effect.provide(host),
    Effect.mapError(filesError),
    writing.withPermits(1),
  );

  const fs = yield* FileSystem.FileSystem;
  const skillFile = (projectId: ProjectId, name: string) =>
    path.join(savedSkillFolder(path, stateDir, projectId), "skills", name, "SKILL.md");

  const readSnapshot = Effect.fn("SavedSkills.readSnapshot")(function* (
    projectId: ProjectId,
    name: string,
  ) {
    if (!SAVED_SKILL_NAME_PATTERN.test(name)) return;
    const file = skillFile(projectId, name);
    if (!(yield* fs.exists(file))) return;
    const canonicalState = yield* fs.realPath(stateDir);
    const expected = path.join(canonicalState, path.relative(stateDir, file));
    if ((yield* fs.realPath(file)) !== expected) return;
    const bytes = yield* fs.readFile(file);
    const decoded = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      catch: filesError,
    }).pipe(Effect.option);
    if (decoded._tag === "None") return;
    const fileContents = decoded.value;
    return { ...fromSkillFile(name, fileContents.replace(/^\uFEFF/u, "")), fileContents };
  }, Effect.mapError(filesError));

  const replaceExisting = Effect.fn("SavedSkills.replaceExisting")(
    function* (
      projectId: ProjectId,
      before: SkillSnapshot,
      after: SkillSnapshot,
      canReplace?: () => boolean,
    ) {
      if (before.name !== after.name) return false;
      const current = yield* readSnapshot(projectId, before.name);
      if (
        current === undefined ||
        !sameText(current, before) ||
        (before.fileContents !== undefined && current.fileContents !== before.fileContents)
      )
        return false;
      const file = skillFile(projectId, before.name);
      const temp = yield* fs.makeTempFileScoped({ directory: path.dirname(file) });
      yield* fs.writeFileString(temp, after.fileContents ?? toSkillFile(after), { mode: 0o600 });
      if (canReplace && !canReplace()) return "canceled" as const;
      yield* fs.rename(temp, file);
      return true;
    },
    Effect.scoped,
    Effect.mapError(filesError),
    writing.withPermits(1),
  );

  return SavedSkills.of({ list, draft, save, remove, readSnapshot, replaceExisting });
});

export const layer = Layer.effect(SavedSkills, make);
