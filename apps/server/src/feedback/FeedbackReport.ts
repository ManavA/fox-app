import { AgentFeedbackKind, AgentFeedbackTrace } from "@t3tools/contracts/agentFeedback";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "T3 tool name, `fox-app` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

export const automaticFeedbackNote = (sent: boolean) =>
  sent
    ? "Queued metadata for delivery, including kind and subject. The report text (expected, actual, workaround), threadId, id and createdAt stayed local. No conversation was sent."
    : "Saved locally. Nothing was sent.";

/** The local report and delivery status for automatic feedback. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  note: Schema.optionalKey(Schema.String),
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses whether to save it and include the conversation. A saved report may be sent to a configured collector if telemetry allows. You will not learn the user’s choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `t3_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in T3 Code under Settings > Maintenance, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `fox-app feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a chat to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `fox-app feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "fox-app feedback cli";

/** Listed `fox-app` command paths a report may name. */
const T3_CLI_COMMANDS: ReadonlyArray<string> = [
  "fox-app",
  "fox-app help",
  "fox-app serve",
  "fox-app app",
  "fox-app pair",
  "fox-app auth",
  "fox-app auth connect-device",
  "fox-app auth connect-device approve",
  "fox-app auth connect-device list",
  "fox-app auth connect-device revoke",
  "fox-app auth pairing",
  "fox-app auth pairing create",
  "fox-app auth pairing list",
  "fox-app auth pairing revoke",
  "fox-app auth session",
  "fox-app auth session issue",
  "fox-app auth session list",
  "fox-app auth session revoke",
  "fox-app environment",
  "fox-app environment name",
  "fox-app environment link",
  "fox-app environment list",
  "fox-app environment unlink",
  "fox-app mcp",
  "fox-app mcp url",
  "fox-app browser",
  "fox-app browser open",
  "fox-app browser setup",
  "fox-app project",
  "fox-app project add",
  "fox-app project remove",
  "fox-app project rename",
  "fox-app thread",
  "fox-app thread list",
  "fox-app thread overview",
  "fox-app thread start",
  "fox-app thread send",
  "fox-app thread show",
  "fox-app thread configure",
  "fox-app thread settle",
  "fox-app thread unsettle",
  "fox-app usage",
  "fox-app usage limits",
  "fox-app usage tokens",
  "fox-app usage cost",
  "fox-app feedback",
  "fox-app feedback list",
  "fox-app workflow",
  "fox-app workflow start",
  "fox-app workflow list",
  "fox-app workflow show",
  "fox-app workflow resume",
  "fox-app workflow watch",
  "fox-app workflow cancel",
  "fox-app workflow signal",
  "fox-app workflow withdraw",
  "fox-app workflow questions",
  "fox-app workflow hooks",
  "fox-app workflow store",
  "fox-app workflow store list",
  "fox-app workflow store set",
  "fox-app workflow store delete",
  "fox-app plan",
  "fox-app plan start",
  "fox-app plan draft",
  "fox-app plan change",
  "fox-app plan list",
  "fox-app plan show",
  "fox-app plan off",
  "fox-app swarm",
  "fox-app swarm start",
  "fox-app swarm list",
  "fox-app swarm wait",
  "fox-app swarm send",
  "fox-app swarm read",
  "fox-app swarm stop",
  "fox-app learning",
  "fox-app learning count",
  "fox-app learning tasks",
  "fox-app learning try",
  "fox-app terminal",
  "fox-app terminal whoami",
  "fox-app terminal list",
  "fox-app terminal open",
  "fox-app terminal send",
  "fox-app terminal read",
  "fox-app terminal wait",
  "fox-app terminal rename",
  "fox-app terminal focus",
  "fox-app terminal close",
  "fox-app up",
  "fox-app status",
  "fox-app service",
  "fox-app service install",
  "fox-app service restart",
  "fox-app service uninstall",
  "fox-app service status",
  "fox-app service protect",
  "fox-app update",
  "fox-app install",
  "fox-app uninstall",
  "fox-app theme",
  "fox-app theme set",
  "fox-app theme clear",
  "fox-app theme show",
  "fox-app trace",
  "fox-app trace summary",
  "fox-app doctor",
  "fox-app policy",
  "fox-app policy show",
  "fox-app policy check",
  "fox-app policy templates",
  "fox-app policy settings",
  "fox-app policy sign",
  "fox-app triage",
  "fox-app connect",
  "fox-app connect link",
  "fox-app connect login",
  "fox-app connect logout",
  "fox-app connect publish",
  "fox-app connect request",
  "fox-app connect request status",
  "fox-app connect request cancel",
  "fox-app connect status",
  "fox-app connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `t3-code-direct` for T3 tools it keeps out of Code Mode.
const T3_PREFIX = /^(?:mcp[-_]{1,2})?t3[-_]?code(?:[-_]direct)?(?:_{1,2}|[.:/])/iu;

/** The bare name of a registered T3 tool however a provider prefixed it, else undefined. */
export const resolveT3ToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveT3McpToolId(name) ?? name.replace(T3_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `t3-code-<thread>_`, underscores and all: the longest name wins.
  if (!/^t3-code-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: a T3 tool, a `fox-app` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (T3_CLI_COMMANDS.includes(subject)) return subject;
  return resolveT3ToolName(subject, toolNames) ?? "general";
};
