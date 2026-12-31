import * as Schema from "effect/Schema";
import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const ChatUsageInput = Schema.Struct({
  /** One chat, or every chat of Fox that worked in the window. */
  threadId: Schema.optional(ThreadId),
  since: Schema.optional(Schema.String),
});
export type ChatUsageInput = typeof ChatUsageInput.Type;

export const ChatUsage = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  /** Everything the agent read, also what came from its cache. */
  inputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  /** From list prices. Null when no answer has a known price. */
  costUsd: Schema.NullOr(Schema.Number),
  /** Some answers have no count or no price, so the chat used more than this. */
  partial: Schema.Boolean,
  lastAt: Schema.String,
});
export type ChatUsage = typeof ChatUsage.Type;

export const ChatUsageResult = Schema.Struct({ chats: Schema.Array(ChatUsage) });
export type ChatUsageResult = typeof ChatUsageResult.Type;

export class ChatUsageError extends Schema.TaggedError<ChatUsageError>()("ChatUsageError", {
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return "Fox could not read what its chats used.";
  }
}
