import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const AgentSessionSource = Schema.Literals(["claudeAgent", "codex", "pi"]);
export type AgentSessionSource = typeof AgentSessionSource.Type;

export const AgentSessionImportSource = Schema.Struct({
  provider: AgentSessionSource,
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
  filePath: TrimmedNonEmptyString,
  size: NonNegativeInt,
  mtimeMs: Schema.NullOr(Schema.Number),
  device: Schema.Number,
  // A decimal string keeps file IDs above 2^53 (common on NTFS) exact. Older
  // records stored a number.
  inode: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  birthtimeMs: Schema.NullOr(Schema.Number),
});
export type AgentSessionImportSource = typeof AgentSessionImportSource.Type;

/** How many days back a scan or import reaches; null reaches back to the first session. */
export const AgentSessionPeriodDays = Schema.NullOr(PositiveInt);
export type AgentSessionPeriodDays = typeof AgentSessionPeriodDays.Type;

export const AgentSessionScanInput = Schema.Struct({
  /** Counts only sessions of this period, without the default scan limits. */
  days: Schema.optional(AgentSessionPeriodDays),
  /** With `days`: also the chats archived in Codex. */
  includeArchived: Schema.optional(Schema.Boolean),
});
export type AgentSessionScanInput = typeof AgentSessionScanInput.Type;

/** An import leaves this much of the disk free. */
export const IMPORT_FREE_SPACE_RESERVE_BYTES = 1024 * 1024 * 1024;

/**
 * About how much the database grows. Each text is kept in two events and two rows, and its search
 * index is three times its size. The events are deleted after a day.
 */
export const estimateImportBytes = (input: {
  readonly textBytes: number;
  readonly messageCount: number;
}) => Math.ceil(input.textBytes * 12 + input.messageCount * 4096);

export const AgentSessionProjectGit = Schema.Struct({
  remoteKey: Schema.NullOr(Schema.String),
  repository: Schema.NullOr(Schema.String),
});
export type AgentSessionProjectGit = typeof AgentSessionProjectGit.Type;

export const AgentSessionProjectCandidate = Schema.Struct({
  path: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  projectId: Schema.optional(ProjectId),
  sources: Schema.Array(AgentSessionSource),
  threadCount: NonNegativeInt,
  lastActiveAt: Schema.NullOr(IsoDateTime),
  alreadyImported: Schema.Boolean,
  git: Schema.optionalKey(Schema.NullOr(AgentSessionProjectGit)),
  /** Scans of a period: roughly the disk space the chats take once imported. */
  estimatedBytes: Schema.optional(NonNegativeInt),
});
export type AgentSessionProjectCandidate = typeof AgentSessionProjectCandidate.Type;

export const AgentSessionScanResult = Schema.Struct({
  candidates: Schema.Array(AgentSessionProjectCandidate),
  scannedAt: IsoDateTime,
  truncated: Schema.optional(Schema.Boolean),
  /** Folders of agents left unread, because macOS asks the person before an app may read there. */
  unreadHomes: Schema.optional(Schema.Array(Schema.String)),
  /** Scans of a period: free space where imported chats are stored, or null when unknown. */
  freeBytes: Schema.optional(Schema.NullOr(NonNegativeInt)),
});
export type AgentSessionScanResult = typeof AgentSessionScanResult.Type;

export const AgentSessionImportInput = Schema.Struct({
  projectId: ProjectId,
  expectedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
});
export type AgentSessionImportInput = typeof AgentSessionImportInput.Type;

export const AgentSessionPeriodImportInput = Schema.Struct({
  ...AgentSessionImportInput.fields,
  days: AgentSessionPeriodDays,
  includeArchived: Schema.optional(Schema.Boolean),
});
export type AgentSessionPeriodImportInput = typeof AgentSessionPeriodImportInput.Type;

/** Counts so far. The last one has `done` equal to `total`. */
export const AgentSessionImportProgress = Schema.Struct({
  total: NonNegativeInt,
  done: NonNegativeInt,
  importedCount: NonNegativeInt,
  /** Continued in Fox and changed outside it since, so left as they are. */
  continuedCount: NonNegativeInt,
  skippedCount: NonNegativeInt,
});
export type AgentSessionImportProgress = typeof AgentSessionImportProgress.Type;

export const WebChatSource = Schema.Literals(["chatgpt", "claude"]);
export type WebChatSource = typeof WebChatSource.Type;

export const WEB_CHAT_MAX_MESSAGES = 1_000;
const WEB_CHAT_MAX_TEXT_LENGTH = 4 * 1024 * 1024;
export const WEB_CHATS_PER_IMPORT = 50;

export const WebChatMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String.check(Schema.isMaxLength(WEB_CHAT_MAX_TEXT_LENGTH)),
  createdAt: IsoDateTime,
});
export type WebChatMessage = typeof WebChatMessage.Type;

/** A chat from the data export of chatgpt.com or claude.ai. */
export const WebChat = Schema.Struct({
  source: WebChatSource,
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/)),
  title: Schema.String.check(Schema.isMaxLength(500)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  messages: Schema.Array(WebChatMessage).check(Schema.isMaxLength(WEB_CHAT_MAX_MESSAGES)),
  omittedMessageCount: NonNegativeInt,
  /** The chat held images, files or voice, which are not imported. */
  omittedMedia: Schema.Boolean,
});
export type WebChat = typeof WebChat.Type;

export const WEB_CHATS_PER_LOOKUP = 5_000;

const WebChatRef = Schema.Struct({ source: WebChatSource, id: WebChat.fields.id });

export const WebChatFindInput = Schema.Struct({
  chats: Schema.Array(WebChatRef).check(Schema.isMaxLength(WEB_CHATS_PER_LOOKUP)),
});
export type WebChatFindInput = typeof WebChatFindInput.Type;

/** The chats that are already threads here, and their projects. */
export const WebChatFindResult = Schema.Struct({
  /** Free space where imported chats are stored, or null when unknown. */
  freeBytes: Schema.NullOr(NonNegativeInt),
  chats: Schema.Array(
    Schema.Struct({ ...WebChatRef.fields, threadId: ThreadId, projectId: ProjectId }),
  ),
});
export type WebChatFindResult = typeof WebChatFindResult.Type;

export const WebChatImportInput = Schema.Struct({
  projectId: ProjectId,
  chats: Schema.Array(WebChat).check(Schema.isMaxLength(WEB_CHATS_PER_IMPORT)),
  /** The agent and model a reply starts with until the person picks another. */
  modelSelection: Schema.optional(ModelSelection),
});
export type WebChatImportInput = typeof WebChatImportInput.Type;

export const WebChatImportResult = Schema.Struct({
  importedCount: NonNegativeInt,
  /** Changed since an earlier import whose chat stays as it is, so added as a second chat. */
  newerCount: NonNegativeInt,
  /** Already in Fox and not continued there, so given the messages it lacked. */
  updatedCount: NonNegativeInt,
  /** Already in Fox, in this project or another one, with nothing to add. */
  existingCount: NonNegativeInt,
  skippedCount: NonNegativeInt,
});
export type WebChatImportResult = typeof WebChatImportResult.Type;

export class AgentSessionImportProjectNotFoundError extends Schema.TaggedError<AgentSessionImportProjectNotFoundError>()(
  "AgentSessionImportProjectNotFoundError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' does not exist.`;
  }
}

export class AgentSessionImportProjectChangedError extends Schema.TaggedError<AgentSessionImportProjectChangedError>()(
  "AgentSessionImportProjectChangedError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' changed directories. Scan for projects again before importing history.`;
  }
}

export class ImportDiskFullError extends Schema.TaggedError<ImportDiskFullError>()(
  "ImportDiskFullError",
  { freeBytes: NonNegativeInt },
) {
  override get message(): string {
    return "The disk is almost full, so the import stopped.";
  }
}

export const AgentSessionImportResult = Schema.Struct({
  importedCount: NonNegativeInt,
  skippedCount: NonNegativeInt,
});
export type AgentSessionImportResult = typeof AgentSessionImportResult.Type;

export class AgentSessionScanError extends Schema.TaggedError<AgentSessionScanError>()(
  "AgentSessionScanError",
  {
    operation: Schema.Literals(["read-settings", "read-projects"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to scan agent sessions during ${this.operation}.`;
  }
}
