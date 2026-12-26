import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { missingWorkspaceMessage } from "@t3tools/contracts/orchestrationV2";
import { ThreadTerminalUnavailableError } from "@t3tools/contracts/terminal";
import * as Schema from "effect/Schema";

export class ProviderInstanceNotFoundError extends Schema.TaggedError<ProviderInstanceNotFoundError>()(
  "ProviderInstanceNotFoundError",
  {
    instanceId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `No provider instance bound to id '${this.instanceId}'`;
  }
}

export { ProviderDriverError } from "@t3tools/provider-core/server/errors";

/** The thread's agent runs in a terminal, and a second process would fork the conversation. */
export class ProviderThreadInTerminalError extends Schema.TaggedError<ProviderThreadInTerminalError>()(
  "ProviderThreadInTerminalError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return new ThreadTerminalUnavailableError({ threadId: this.threadId, reason: "already-open" })
      .message;
  }
}

export class ProviderWorkspaceMissingError extends Schema.TaggedError<ProviderWorkspaceMissingError>()(
  "ProviderWorkspaceMissingError",
  {
    threadId: Schema.String,
    cwd: Schema.String,
  },
) {
  override get message(): string {
    return missingWorkspaceMessage(this.cwd);
  }
}
