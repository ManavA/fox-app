import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SavedSkill } from "@t3tools/contracts/savedSkills";
import { type SavedTask, TaughtTask } from "@t3tools/contracts/taughtTasks";
import { loopWords, showMarks, stepWords, taskWithoutTyped } from "@t3tools/shared/taughtTaskWords";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { savedSkillFolder } from "../savedSkills/savedSkillFiles.ts";

/** Beside SKILL.md. Agents read the text, Fox plays this. */
const FILE = "task.json";
const TaskFile = Schema.fromJsonString(TaughtTask);
const decode = Schema.decodeUnknownEffect(TaskFile);
const encode = Schema.encodeEffect(TaskFile);

const fileOf = (path: Path.Path, stateDir: string, projectId: ProjectId | null, name: string) =>
  path.join(savedSkillFolder(path, stateDir, projectId), "skills", name, FILE);

export const readTask = Effect.fn("readTask")(function* (stateDir: string, skill: SavedSkill) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const task = yield* fs
    .readFileString(fileOf(path, stateDir, skill.projectId, skill.name))
    .pipe(Effect.flatMap(decode), Effect.option);
  if (task._tag === "None") return undefined;
  const { projectId, name, description } = skill;
  return { projectId, name, description, task: task.value } satisfies SavedTask;
});

export const writeTask = Effect.fn("writeTask")(function* (
  stateDir: string,
  { projectId, name, task }: Pick<SavedTask, "projectId" | "name" | "task">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = fileOf(path, stateDir, projectId, name);
  yield* fs.writeFileString(`${file}.new`, yield* encode(task), { mode: 0o600 });
  yield* fs.rename(`${file}.new`, file);
});

/** The steps that nobody has saved yet, so that a restart of Fox does not lose them. */
const draftOf = (path: Path.Path, stateDir: string) =>
  path.join(stateDir, "taught-task-draft.json");

export const readDraft = Effect.fn("readDraft")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const draft = yield* fs
    .readFileString(draftOf(yield* Path.Path, stateDir))
    .pipe(Effect.flatMap(decode), Effect.option);
  return draft._tag === "Some" ? draft.value : null;
});

export const writeDraft = Effect.fn("writeDraft")(function* (
  stateDir: string,
  draft: TaughtTask | null,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = draftOf(yield* Path.Path, stateDir);
  if (draft === null) return yield* fs.remove(file, { force: true });
  yield* fs.writeFileString(`${file}.new`, yield* encode(draft), { mode: 0o600 });
  yield* fs.rename(`${file}.new`, file);
});

const INTRODUCTION = "A person showed Fox this task once.";

/** Also true for a file that cannot be read. */
export const isTaughtSkill = Effect.fn("isTaughtSkill")(function* (
  stateDir: string,
  { projectId, name }: Pick<SavedSkill, "projectId" | "name">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs
    .exists(fileOf(path, stateDir, projectId, name))
    .pipe(Effect.orElseSucceed(() => true));
});

/** The skill for someone who may not see what was typed while its task was shown. */
export const skillWithoutTyped = Effect.fn("skillWithoutTyped")(function* (
  stateDir: string,
  skill: SavedSkill,
) {
  const { name, instructions } = skill;
  if (!instructions.includes(INTRODUCTION) && !(yield* isTaughtSkill(stateDir, skill)))
    return skill;
  const saved = yield* readTask(stateDir, skill);
  const isAsWritten =
    saved !== undefined && instructions === taskInstructions(name, saved.task).trim();
  return {
    ...skill,
    instructions: isAsWritten
      ? taskInstructions(name, taskWithoutTyped(saved.task))
      : "This document of a taught task was changed, so devices that may only watch do not see its text.",
  };
});

/** What an agent reads. The steps are there to understand the task, not to do it by hand. */
export const taskInstructions = (name: string, task: TaughtTask) => {
  const show = showMarks(task);
  const lines = task.items.flatMap((item) =>
    item.do === "each"
      ? [
          loopWords(item, task),
          ...item.steps.map((step) => `  - ${stepWords(step, show, task.system)}`),
        ]
      : [stepWords(item, show, task.system)],
  );
  let number = 0;
  const fields = task.fields.map(({ id, name, kind, columns, date }) => {
    const about =
      kind === "list"
        ? `one line for each round, with ${(columns ?? []).join(", ")} split by tabs`
        : date === undefined
          ? kind
          : "date, worked out for today when left out";
    return `- \`${id}\`: ${name} (${about})`;
  });
  return [
    `${INTRODUCTION} Run it with the tool \`computer_task\` and \`task\`: \`${name}\`. Do not repeat the steps by hand.`,
    ...(fields.length === 0 ? [] : ["Values that can change:", fields.join("\n")]),
    "When it answers `running`, call it again with `run`. When it answers `find`, a control moved or has another name: choose the candidate that does the same and pass its id as `use`. When it answers `asks`, only the person can continue, and Fox shows them the question: tell them, then call it again with `run`.",
    `Steps:\n\n${lines.map((line) => (line.startsWith("  ") ? line : `${++number}. ${line}`)).join("\n")}`,
  ].join("\n\n");
};
