import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

/** fox-db takes no longer note, and keeps each one on a single line. */
export const MEMORY_NOTE_MAX_CHARS = 360;

const MemoryHandle = Schema.String.check(Schema.isPattern(/^g:[0-9a-f]+$/));
const MemoryText = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(MEMORY_NOTE_MAX_CHARS),
);

export const MemoryNote = Schema.Struct({
  handle: MemoryHandle,
  text: Schema.String,
  kind: Schema.String,
  /** Null for a note that belongs to all projects. */
  projectId: Schema.NullOr(ProjectId),
  /** False when an agent saved it. */
  byPerson: Schema.Boolean,
  savedAt: Schema.NullOr(Schema.String),
  archived: Schema.Boolean,
  /** Chats whose agent was shown the note, the latest first. */
  chats: Schema.Array(Schema.Struct({ threadId: ThreadId, title: Schema.String })),
});
export type MemoryNote = typeof MemoryNote.Type;

export const MemoryListResult = Schema.Struct({ notes: Schema.Array(MemoryNote) });
export type MemoryListResult = typeof MemoryListResult.Type;

export const MemoryChangeInput = Schema.Union([
  Schema.TaggedStruct("save", {
    text: MemoryText,
    /** The project of the note, and where fox-db runs for a note that belongs to all. */
    projectId: ProjectId,
    scope: Schema.Literals(["project", "all"]),
  }),
  Schema.TaggedStruct("edit", { handle: MemoryHandle, text: MemoryText }),
  /** The note is hidden at once and gone a few seconds later, so `undelete` can still keep it. */
  Schema.TaggedStruct("delete", { handle: MemoryHandle }),
  Schema.TaggedStruct("undelete", { handle: MemoryHandle }),
  /** Takes a note back from the archive. */
  Schema.TaggedStruct("restore", { handle: MemoryHandle }),
]);
export type MemoryChangeInput = typeof MemoryChangeInput.Type;

export const MemoryChangeResult = Schema.Struct({ handle: MemoryHandle });
export type MemoryChangeResult = typeof MemoryChangeResult.Type;

export class MemoryError extends Schema.TaggedError<MemoryError>()("MemoryError", {
  reason: Schema.Literals([
    "missing",
    "too-old",
    "not-a-person",
    "agent",
    "private",
    "off",
    "not-found",
    "failed",
  ]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "missing":
        return "FoxDB is not installed on this computer.";
      case "too-old":
        return "Memory needs a newer FoxDB on this computer.";
      case "not-a-person":
        return "Only a person can change the memory.";
      case "agent":
        return "FoxDB refused, because an agent started Fox.";
      case "private":
        return "FoxDB does not keep passwords or keys.";
      case "off":
        return "Memory is off for this project.";
      case "not-found":
        return "This note is gone.";
      case "failed":
        return "FoxDB could not do this.";
    }
  }
}
