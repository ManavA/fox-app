/** Texts a person saved to send again. Plain Markdown files, so people can edit and share them. */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type SavedPrompt,
  SAVED_PROMPT_MAX_CHARS,
  SAVED_PROMPT_NAME_PATTERN,
  SavedPromptError,
  type SavedPromptPlace,
  type SavedPromptRemoveInput,
  type SavedPromptSaveInput,
  type SavedPromptSaveResult,
  type SavedPromptsListInput,
} from "@t3tools/contracts/savedPrompts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";

const MAX_PROMPTS = 500;
const MAX_FILE_BYTES = SAVED_PROMPT_MAX_CHARS * 4;

export class SavedPrompts extends Context.Service<
  SavedPrompts,
  {
    /** Those of all projects, and those of this one. The nearest place comes first. */
    readonly list: (
      input: SavedPromptsListInput,
    ) => Effect.Effect<ReadonlyArray<SavedPrompt>, SavedPromptError>;
    readonly save: (
      input: SavedPromptSaveInput,
    ) => Effect.Effect<SavedPromptSaveResult, SavedPromptError>;
    readonly remove: (input: SavedPromptRemoveInput) => Effect.Effect<void, SavedPromptError>;
  }
>()("t3/savedSkills/SavedPrompts") {}

const isSavedPromptError = Schema.is(SavedPromptError);
const filesError = (cause: unknown) =>
  isSavedPromptError(cause) ? cause : new SavedPromptError({ reason: "files", cause });

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const writing = yield* Semaphore.make(1);

  /** A repository can hold a link that leads elsewhere, so the real place decides. */
  const sharedFolder = Effect.fnUntraced(function* (projectId: ProjectId) {
    const project = Option.getOrUndefined(yield* projects.getById(projectId));
    if (project === undefined || project.workspaceRoot === "") {
      return yield* new SavedPromptError({ reason: "no-project" });
    }
    const root = yield* fs.realPath(project.workspaceRoot);
    let folder = root;
    for (const part of [".fox", "prompts"]) {
      folder = path.join(folder, part);
      if (!(yield* fs.exists(folder))) continue;
      if ((yield* fs.realPath(folder)) !== folder) {
        return yield* new SavedPromptError({ reason: "outside-project" });
      }
    }
    return folder;
  });

  const folderOf = Effect.fnUntraced(function* (
    place: SavedPromptPlace,
    projectId: ProjectId | null,
  ) {
    if (place === "all") return path.join(stateDir, "saved-prompts", "all");
    if (projectId === null) return yield* new SavedPromptError({ reason: "no-project" });
    return place === "shared"
      ? yield* sharedFolder(projectId)
      : path.join(stateDir, "saved-prompts", "projects", encodeURIComponent(projectId));
  });

  const promptFiles = (folder: string) =>
    fs.readDirectory(folder).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  /** The file as the folder has it: some systems write accents as separate characters. */
  const fileOf = (files: ReadonlyArray<string>, name: string) =>
    files.find((file) => file.normalize("NFC") === `${name}.md`);

  const readPrompt = Effect.fnUntraced(function* (folder: string, entry: string) {
    const file = path.join(folder, entry);
    if ((yield* fs.realPath(file)) !== path.join(yield* fs.realPath(folder), entry))
      return undefined;
    const info = yield* fs.stat(file);
    if (info.type !== "File" || Number(info.size) > MAX_FILE_BYTES) return undefined;
    return (yield* fs.readFileString(file)).trim();
  });

  const listPlace = Effect.fnUntraced(function* (
    place: SavedPromptPlace,
    projectId: ProjectId | null,
  ) {
    const folder = yield* folderOf(place, projectId);
    const files = yield* promptFiles(folder);
    const names = [...new Set(files.map((file) => file.normalize("NFC")))]
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.slice(0, -3))
      .filter((name) => name.length <= 64 && SAVED_PROMPT_NAME_PATTERN.test(name))
      .toSorted()
      .slice(0, MAX_PROMPTS);
    const found = yield* Effect.forEach(
      names,
      (name) =>
        readPrompt(folder, fileOf(files, name)!).pipe(
          Effect.orElseSucceed(() => undefined),
          Effect.map((text) => (text ? [{ place, name, text } satisfies SavedPrompt] : [])),
        ),
      { concurrency: 8 },
    );
    return found.flat();
  });

  const list = Effect.fn("SavedPrompts.list")(function* ({ projectId }: SavedPromptsListInput) {
    const own =
      projectId === null
        ? []
        : yield* Effect.forEach(["project", "shared"] as const, (place) =>
            // A chat without a project folder, or a folder that leads away, has no shared prompts.
            listPlace(place, projectId).pipe(
              Effect.catchTags({ SavedPromptError: () => Effect.succeed([]) }),
            ),
          );
    return [...own.flat(), ...(yield* listPlace("all", null))];
  }, Effect.mapError(filesError));

  const save = Effect.fn("SavedPrompts.save")(
    function* ({ projectId, prompt, replaces }: SavedPromptSaveInput) {
      const folder = yield* folderOf(prompt.place, projectId);
      const entry = fileOf(yield* promptFiles(folder), prompt.name);
      const current =
        entry === undefined
          ? undefined
          : yield* readPrompt(folder, entry).pipe(Effect.orElseSucceed(() => undefined));
      if (entry !== undefined && current === undefined) {
        return yield* new SavedPromptError({ reason: "unreadable" });
      }
      const text = prompt.text.trim();
      if (current !== undefined && current !== text && current !== replaces?.trim()) {
        return { _tag: "Exists", text: current } satisfies SavedPromptSaveResult;
      }
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* writeFileStringAtomically({
        filePath: path.join(folder, entry ?? `${prompt.name}.md`),
        contents: `${text}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      return { _tag: "Saved" } satisfies SavedPromptSaveResult;
    },
    Effect.mapError(filesError),
    writing.withPermits(1),
  );

  const remove = Effect.fn("SavedPrompts.remove")(
    function* ({ projectId, place, name }: SavedPromptRemoveInput) {
      const folder = yield* folderOf(place, projectId);
      const entry = fileOf(yield* promptFiles(folder), name);
      if (entry !== undefined) yield* fs.remove(path.join(folder, entry), { force: true });
    },
    Effect.mapError(filesError),
    writing.withPermits(1),
  );

  return SavedPrompts.of({ list, save, remove });
});

export const layer = Layer.effect(SavedPrompts, make);
