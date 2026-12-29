import * as Schema from "effect/Schema";

/** Names one process for good: another one with the same pid started at another moment. */
export const AgentProgramRef = Schema.Struct({
  pid: Schema.Int,
  startedAt: Schema.String,
});
export type AgentProgramRef = typeof AgentProgramRef.Type;

/** A program that an agent of a chat started and that still runs. */
export const AgentProgram = Schema.Struct({
  ...AgentProgramRef.fields,
  name: Schema.String,
  /** The whole command line, cut when it is very long. */
  command: Schema.String,
  /** The title of the chat. */
  chat: Schema.String,
  since: Schema.String,
  /** What only holds the sandbox of this program open, and has to end with it. */
  launchers: Schema.optional(Schema.Array(AgentProgramRef)),
});
export type AgentProgram = typeof AgentProgram.Type;

/**
 * What the person answered after a refusal that named programs. Only a person's app may send it.
 * `withoutLook` counts only while Fox cannot look which programs run.
 */
export const AgentProgramsAnswer = Schema.Union([
  /** Exactly the programs the person saw and agreed to stop. */
  Schema.Struct({ stop: Schema.Array(AgentProgramRef) }),
  Schema.Struct({ withoutLook: Schema.Literal(true) }),
]);
export type AgentProgramsAnswer = typeof AgentProgramsAnswer.Type;
