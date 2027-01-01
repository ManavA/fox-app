import * as Schema from "effect/Schema";

import { ProjectId } from "./baseSchemas.ts";

/** Letters and digits of any script, joined by single hyphens: it is a file name and follows "/". */
export const SAVED_PROMPT_NAME_PATTERN = /^[\p{L}\p{M}\p{N}]+(?:-[\p{L}\p{M}\p{N}]+)*$/u;
export const SAVED_PROMPT_MAX_CHARS = 50_000;

export const SavedPromptName = Schema.String.check(
  Schema.isPattern(SAVED_PROMPT_NAME_PATTERN),
  Schema.isMaxLength(64),
);

/** `shared` is a file in the project's `.fox/prompts`, which its Git repository can carry. */
export const SavedPromptPlace = Schema.Literals(["all", "project", "shared"]);
export type SavedPromptPlace = typeof SavedPromptPlace.Type;

export const SavedPrompt = Schema.Struct({
  place: SavedPromptPlace,
  name: SavedPromptName,
  text: Schema.String,
});
export type SavedPrompt = typeof SavedPrompt.Type;

/** Null for a chat without a project: only the prompts of all projects. */
export const SavedPromptsListInput = Schema.Struct({ projectId: Schema.NullOr(ProjectId) });
export type SavedPromptsListInput = typeof SavedPromptsListInput.Type;

export const SavedPromptSaveInput = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  prompt: Schema.Struct({
    ...SavedPrompt.fields,
    text: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(SAVED_PROMPT_MAX_CHARS)),
  }),
  /** The saved text the person saw and agreed to replace; null when they saw none. */
  replaces: Schema.NullOr(Schema.String),
});
export type SavedPromptSaveInput = typeof SavedPromptSaveInput.Type;

export const SavedPromptSaveResult = Schema.Union([
  Schema.TaggedStruct("Saved", {}),
  /** Nothing was written: this place holds other text under the name than the person saw. */
  Schema.TaggedStruct("Exists", { text: Schema.String }),
]);
export type SavedPromptSaveResult = typeof SavedPromptSaveResult.Type;

export const SavedPromptRemoveInput = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  place: SavedPromptPlace,
  name: SavedPromptName,
});
export type SavedPromptRemoveInput = typeof SavedPromptRemoveInput.Type;

export class SavedPromptError extends Schema.TaggedError<SavedPromptError>()("SavedPromptError", {
  reason: Schema.Literals(["no-project", "outside-project", "unreadable", "files"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message() {
    switch (this.reason) {
      case "no-project":
        return "This project has no folder on this computer.";
      case "outside-project":
        return "The prompts folder of this project leads outside the project.";
      case "unreadable":
        return "A file with this name is there, but it cannot be shown. Choose another name.";
      case "files":
        return "Fox could not read or change the saved prompts.";
    }
  }
}
