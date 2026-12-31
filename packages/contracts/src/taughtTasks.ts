import * as Schema from "effect/Schema";

import { ProjectId } from "./baseSchemas.ts";
import { SavedSkillText } from "./savedSkills.ts";

const Place = Schema.Struct({ role: Schema.String, name: Schema.String });

/** How a control is found again. Texts may hold `{{field}}`. */
export const TaskControl = Schema.Struct({
  role: Schema.String,
  name: Schema.String,
  /** Names it was found under later, after its app changed. */
  also: Schema.optionalKey(Schema.Array(Schema.String)),
  path: Schema.Array(Place),
  nth: Schema.Int,
  row: Schema.optionalKey(
    Schema.Struct({ table: Schema.String, index: Schema.Int, cells: Schema.Array(Schema.String) }),
  ),
});
export type TaskControl = typeof TaskControl.Type;

const TaskApp = Schema.Struct({ id: Schema.String, name: Schema.String });

/** What the helper writes down while a person shows a task. */
export const RecordedItem = Schema.Struct({
  at: Schema.Finite,
  do: Schema.Literals([
    "click",
    "set",
    "type",
    "key",
    "menu",
    "copy",
    "drag",
    "secret",
    "skipped",
    "full",
  ]),
  app: Schema.optionalKey(TaskApp),
  window: Schema.optionalKey(Schema.String),
  control: Schema.optionalKey(TaskControl),
  to: Schema.optionalKey(TaskControl),
  text: Schema.optionalKey(Schema.NullOr(Schema.String)),
  value: Schema.optionalKey(Schema.NullOr(Schema.String)),
  keys: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.Array(Schema.String)),
  count: Schema.optionalKey(Schema.Int),
  button: Schema.optionalKey(Schema.String),
  checked: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  too_long: Schema.optionalKey(Schema.Boolean),
});
export type RecordedItem = typeof RecordedItem.Type;

export const TaskStep = Schema.Struct({
  id: Schema.String,
  /** `you`: the person does it, because Fox keeps no secret. */
  do: Schema.Literals(["click", "set", "type", "key", "menu", "copy", "drag", "you"]),
  app: TaskApp,
  window: Schema.String,
  control: Schema.optionalKey(TaskControl),
  to: Schema.optionalKey(TaskControl),
  text: Schema.optionalKey(Schema.String),
  keys: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.Array(Schema.String)),
  count: Schema.optionalKey(Schema.Int),
  button: Schema.optionalKey(Schema.String),
  checked: Schema.optionalKey(Schema.Boolean),
  /** copy: what stood around the copied part. */
  around: Schema.optionalKey(Schema.Struct({ before: Schema.String, after: Schema.String })),
  /** How long the person waited before it. */
  waited: Schema.optionalKey(Schema.Finite),
  /** The person wants to be asked before it. Risky steps ask in any case. */
  ask: Schema.optionalKey(Schema.Boolean),
  /** Other titles that a person accepted for its window. */
  windows: Schema.optionalKey(Schema.Array(Schema.String)),
  /** A person said that this step shows nothing when it works. */
  quiet: Schema.optionalKey(Schema.Boolean),
});
export type TaskStep = typeof TaskStep.Type;

export const TaskLoop = Schema.Struct({
  id: Schema.String,
  do: Schema.Literal("each"),
  over: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("rows"),
      app: TaskApp,
      window: Schema.String,
      table: TaskControl,
    }),
    /** One line of the field for each round, its columns split by tabs. */
    Schema.Struct({ kind: Schema.Literal("list"), field: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal("files"),
      field: Schema.String,
      ending: Schema.String,
    }),
  ]),
  steps: Schema.Array(TaskStep),
});
export type TaskLoop = typeof TaskLoop.Type;

export const TaskField = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]*$/u)),
  name: Schema.String,
  kind: Schema.Literals(["text", "date", "file", "folder", "list"]),
  /** The value of the recording, used when nothing else is given. */
  value: Schema.String,
  /** Worked out anew on the day of each run. */
  date: Schema.optionalKey(
    Schema.Struct({
      format: Schema.String,
      from: Schema.Literals(["today", "month-start", "month-end"]),
      shift: Schema.Int,
    }),
  ),
  columns: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type TaskField = typeof TaskField.Type;

export const TaskItem = Schema.Union([TaskLoop, TaskStep]);
export type TaskItem = typeof TaskItem.Type;

export const TaughtTask = Schema.Struct({
  version: Schema.Literal(1),
  /** Where it was shown, for the names of its keys. macOS when left out. */
  system: Schema.optionalKey(Schema.Literals(["macos", "linux", "windows"])),
  items: Schema.Array(TaskItem).check(Schema.isMaxLength(2_000)),
  fields: Schema.Array(TaskField).check(Schema.isMaxLength(100)),
  /** Apps that were used while recording and that Fox never watches. */
  skipped: Schema.Array(Schema.String),
});
export type TaughtTask = typeof TaughtTask.Type;

const TaskProject = Schema.NullOr(ProjectId);

export const SavedTask = Schema.Struct({
  projectId: TaskProject,
  name: Schema.String,
  description: Schema.String,
  task: TaughtTask,
});
export type SavedTask = typeof SavedTask.Type;

export const TaskCandidate = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  name: Schema.String,
  near: Schema.String,
});
export type TaskCandidate = typeof TaskCandidate.Type;

export const TaskRun = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /**
   * `asks`: a person must agree before the step. `find`: the control is not where it was.
   * `next`: a trial waits before each step.
   */
  status: Schema.Literals(["running", "next", "asks", "find", "done", "failed", "stopped"]),
  step: Schema.optionalKey(Schema.String),
  /** The step in words, with the values of this run. */
  words: Schema.optionalKey(Schema.String),
  done: Schema.Int,
  round: Schema.optionalKey(Schema.Struct({ at: Schema.Int, of: Schema.Int })),
  message: Schema.optionalKey(Schema.String),
  candidates: Schema.optionalKey(Schema.Array(TaskCandidate)),
});
export type TaskRun = typeof TaskRun.Type;

export const TaughtTasksState = Schema.Struct({
  /** Whether this device may start a recording: only the app on the computer itself. */
  canRecord: Schema.Boolean,
  recording: Schema.NullOr(
    Schema.Struct({
      paused: Schema.Boolean,
      steps: Schema.Int,
      last: Schema.NullOr(Schema.String),
    }),
  ),
  draft: Schema.NullOr(TaughtTask),
  run: Schema.NullOr(TaskRun),
  tasks: Schema.Array(SavedTask),
});
export type TaughtTasksState = typeof TaughtTasksState.Type;

export const TaughtTasksRecordInput = Schema.Struct({
  action: Schema.Literals(["start", "pause", "resume", "stop", "discard"]),
});

export const TaughtTasksSaveInput = Schema.Struct({
  projectId: TaskProject,
  name: SavedSkillText.fields.name,
  description: SavedSkillText.fields.description,
  task: TaughtTask,
  /** The saved task this one changes, when it may be replaced. */
  replaces: Schema.NullOr(Schema.Struct({ projectId: TaskProject, name: Schema.String })),
});
export type TaughtTasksSaveInput = typeof TaughtTasksSaveInput.Type;

export const TaskValue = Schema.Struct({ field: Schema.String, value: Schema.String });

export const TaughtTasksRunInput = Schema.Struct({
  /** A saved task, or one that is being edited. */
  task: Schema.Union([
    Schema.Struct({ projectId: TaskProject, name: Schema.String }),
    Schema.Struct({ draft: TaughtTask }),
  ]),
  values: Schema.Array(TaskValue),
  stepwise: Schema.Boolean,
});
export type TaughtTasksRunInput = typeof TaughtTasksRunInput.Type;

export const TaughtTasksAnswerInput = Schema.Struct({
  run: Schema.String,
  answer: Schema.Union([
    Schema.Literals(["continue", "stop"]),
    Schema.Struct({ use: Schema.String }),
  ]),
});
export type TaughtTasksAnswerInput = typeof TaughtTasksAnswerInput.Type;

export class TaughtTaskError extends Schema.TaggedError<TaughtTaskError>()("TaughtTaskError", {
  code: Schema.String,
  message: Schema.String,
}) {}
