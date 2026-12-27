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
  reason: Schema.Literals(["nothing-to-save", "chat-unreadable", "agent-failed", "files"]),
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
      case "files":
        return "Fox could not read or change the saved skills.";
    }
  }
}
