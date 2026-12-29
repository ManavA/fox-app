import * as Schema from "effect/Schema";

import { ProjectId, ThreadId } from "./baseSchemas.ts";

export const SAVED_SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** What an agent reads: the description decides when it uses the skill, the instructions how. */
export const SavedSkillText = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(SAVED_SKILL_NAME_PATTERN), Schema.isMaxLength(64)),
  description: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(1_024)),
  instructions: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(50_000)),
});
export type SavedSkillText = typeof SavedSkillText.Type;

/** A model's proposal. The person corrects it, so nothing about it is checked yet. */
export const SavedSkillDraft = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  instructions: Schema.String,
});
export type SavedSkillDraft = typeof SavedSkillDraft.Type;

/** Null for a skill that chats of every project get. */
const SavedSkillProject = Schema.NullOr(ProjectId);

export const SavedSkill = Schema.Struct({
  projectId: SavedSkillProject,
  ...SavedSkillDraft.fields,
});
export type SavedSkill = typeof SavedSkill.Type;

export const SavedSkillDraftInput = Schema.Struct({ threadId: ThreadId });

export const SavedSkillSaveInput = Schema.Struct({
  projectId: SavedSkillProject,
  skill: SavedSkillText,
  /** The saved text the person saw and agreed to replace; null when they saw none. */
  replaces: Schema.NullOr(SavedSkillDraft),
});
export type SavedSkillSaveInput = typeof SavedSkillSaveInput.Type;

export const SavedSkillSaveResult = Schema.Union([
  Schema.TaggedStruct("Saved", {}),
  /** Nothing was written: this place holds other text under the name than the person saw. */
  Schema.TaggedStruct("Exists", { current: SavedSkill }),
  /** Nothing was written: agents would see two skills of this name. */
  Schema.TaggedStruct("NameTaken", { by: Schema.Literals(["all-projects", "project", "agent"]) }),
]);
export type SavedSkillSaveResult = typeof SavedSkillSaveResult.Type;

export const SavedSkillRemoveInput = Schema.Struct({
  projectId: SavedSkillProject,
  name: SavedSkillText.fields.name,
});
export type SavedSkillRemoveInput = typeof SavedSkillRemoveInput.Type;

export class SavedSkillError extends Schema.TaggedError<SavedSkillError>()("SavedSkillError", {
  reason: Schema.Literals([
    "nothing-to-save",
    "chat-unreadable",
    "agent-failed",
    "files",
    "proposal-not-pending",
  ]),
  detail: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message() {
    switch (this.reason) {
      case "nothing-to-save":
        return "This chat has no finished steps that would help again.";
      case "chat-unreadable":
        return "Fox could not read this chat.";
      case "agent-failed":
        return this.detail ?? "The agent could not write the skill.";
      case "proposal-not-pending":
        return "The proposal is no longer pending.";
      case "files":
        return "Fox could not read or change the saved skills.";
    }
  }
}

export const SkillImprovementMode = Schema.Literals(["off", "ask", "automatic"]);
export type SkillImprovementMode = typeof SkillImprovementMode.Type;

export const SkillImprovementEvidence = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals([
    "failed-check",
    "fixed-check",
    "correction",
    "undo",
    "repeated-command",
    "slow-step",
  ]),
  detail: Schema.String,
});
export type SkillImprovementEvidence = typeof SkillImprovementEvidence.Type;

/** Why a test run gave no result. */
export const SkillTrialProblem = Schema.Literals([
  "agent-missing",
  "agent-settings",
  "sign-in",
  "usage-limit",
  "agent-failed",
  "agent-timeout",
  "sandbox",
  "packages",
  "tools",
  "checkout",
  "judge-timeout",
  "judge-silent",
]);
export type SkillTrialProblem = typeof SkillTrialProblem.Type;

/** What decided a test, and its numbers. */
export const SkillTrialMeasure = Schema.Struct({
  by: Schema.Literals(["result", "work", "habit"]),
  /** Tasks solved or done as the rule asks with it, or tasks that show the change in work. */
  count: Schema.Number,
  without: Schema.optionalKey(Schema.Number),
  of: Schema.Number,
  /** Tokens with the rule against tokens without it, in the middle task. */
  percent: Schema.optionalKey(Schema.Number),
});
export type SkillTrialMeasure = typeof SkillTrialMeasure.Type;

export const SkillImprovementEntry = Schema.Struct({
  id: Schema.String,
  projectId: ProjectId,
  name: SavedSkillText.fields.name,
  evidence: Schema.Array(SkillImprovementEvidence),
  baseline: Schema.Number,
  candidate: Schema.Number,
  total: Schema.optionalKey(Schema.Number),
  examSize: Schema.optionalKey(Schema.Number),
  /** Results on made-up faults never count as proof for real work. */
  testedOn: Schema.optionalKey(Schema.Literals(["past", "made-up"])),
  measure: Schema.optionalKey(SkillTrialMeasure),
  /** No program can see whether an agent keeps to it. */
  uncheckable: Schema.optionalKey(Schema.Boolean),
  /** The last test could not run. */
  problem: Schema.optionalKey(SkillTrialProblem),
  parentId: Schema.optionalKey(Schema.String),
  depth: Schema.optionalKey(Schema.Number),
  writer: Schema.optionalKey(Schema.Boolean),
  verdict: Schema.optionalKey(Schema.Literals(["kept", "refused", "costs-more", "not-proven"])),
  removed: Schema.optionalKey(Schema.String),
  added: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(180))),
  status: Schema.Literals([
    "waiting",
    "ready",
    "applying",
    "kept",
    "dropped",
    "tested",
    "dismissed",
    "reverting",
    "undone",
    "reverted",
    "superseded",
  ]),
});
export type SkillImprovementEntry = typeof SkillImprovementEntry.Type;

const LearnedLesson = Schema.Struct({
  id: Schema.String,
  project: Schema.String,
  text: Schema.String,
  effect: Schema.Literals(["insufficient", "helped", "no-effect", "harmful"]),
  disabled: Schema.Boolean,
  on: Schema.optionalKey(Schema.Boolean),
  tested: Schema.optionalKey(Schema.Boolean),
  /** Its copy in fox-db is not deleted yet. */
  removing: Schema.optionalKey(Schema.Boolean),
  /** Set when its text holds words that the project's files chose. */
  source: Schema.optionalKey(Schema.Literal("repository")),
  threadId: Schema.optionalKey(ThreadId),
  /** Chats that ran its check, with the rule and without it. */
  uses: Schema.optionalKey(
    Schema.Struct({
      given: Schema.Number,
      givenFailures: Schema.Number,
      heldOut: Schema.Number,
      heldOutFailures: Schema.Number,
    }),
  ),
});

export const SkillImprovementView = Schema.Struct({
  mode: SkillImprovementMode,
  entries: Schema.Array(SkillImprovementEntry),
  tests: Schema.optionalKey(
    Schema.Struct({
      allowed: Schema.Boolean,
      improveWriter: Schema.Boolean,
      /** Tests run on the local model. */
      local: Schema.optionalKey(Schema.Boolean),
      minutesPerRun: Schema.Number,
      runsPerWeek: Schema.Number,
      usedThisWeek: Schema.Number,
      /** Past tasks that a test can use, in the project that has the most. Absent before a count. */
      pastTasks: Schema.optionalKey(Schema.Number),
      /** Working code with one fault that Fox put in. Counted apart from past work. */
      madeUpTasks: Schema.optionalKey(Schema.Number),
    }),
  ),
  requestedId: Schema.optionalKey(Schema.String),
  lessons: Schema.optionalKey(Schema.Array(LearnedLesson)),
  localModel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  unavailable: Schema.optionalKey(
    Schema.Literals([
      "platform",
      "bubblewrap",
      "mac-sandbox",
      "node",
      "trial-storage",
      "codex-setup",
      "codex-sign-in",
      "codex-usage",
    ]),
  ),
});

export type SkillImprovementView = typeof SkillImprovementView.Type;

export const SkillImprovementAction = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^(?:\d+|[0-9a-f]{24})$/u)),
  action: Schema.Literals([
    "try",
    "keep",
    "dismiss",
    "undo",
    "test-model",
    "disable-lesson",
    "forget-lesson",
    "use-lesson",
    "allow-tests",
    "stop-tests",
    "improve-writer",
    "leave-writer",
    "test-locally",
    "test-with-codex",
  ]),
});
export type SkillImprovementAction = typeof SkillImprovementAction.Type;
