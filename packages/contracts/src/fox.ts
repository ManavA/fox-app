import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, ProjectId, ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const FoxReference = Schema.String.check(Schema.isPattern(/^[gh]:[0-9a-f]+$/));
// A leading dash would read as a flag, and a bare c: or s: handle can name another project's code.
const FoxTarget = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.isPattern(/^(?![cs]:)[^-\s\u0000-\u001f\u007f][^\u0000-\u001f\u007f]*$/u),
);

/**
 * `unindexed` covers a missing store too. `not-found` is a project or thread this server lacks,
 * never a symbol.
 */
export class FoxError extends Schema.TaggedError<FoxError>()("FoxError", {
  reason: Schema.Literals([
    "missing",
    "too-old",
    "unindexed",
    "no-commit",
    "no-git",
    "not-found",
    "timed-out",
    "failed",
  ]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "missing":
        return "The fox CLI is unavailable on this host.";
      case "too-old":
        return "The fox CLI on this host is too old.";
      case "unindexed":
        return "This project is not indexed in FoxDB.";
      case "no-commit":
        return "This checkout has no commit yet.";
      case "no-git":
        return "This folder is not in a Git repository.";
      case "not-found":
        return "The project or thread could not be found.";
      case "timed-out":
        return "The fox CLI took too long to answer.";
      case "failed":
        return "The fox CLI could not answer.";
    }
  }
}

export const FoxReadInput = Schema.Struct({
  projectId: ProjectId,
  view: Schema.Literals(["memory", "board"]),
  cursor: Schema.optional(NonNegativeInt),
  kind: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-z][a-z-]{0,31}$/))),
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  reference: Schema.optional(FoxReference),
});
export type FoxReadInput = typeof FoxReadInput.Type;

export const FoxEntry = Schema.Struct({
  handle: FoxReference,
  kind: Schema.String,
  at: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  title: Schema.String,
  /** Null in a list; set when one reference is read. */
  body: Schema.NullOr(Schema.String),
  topic: Schema.NullOr(Schema.String),
  claimedBy: Schema.NullOr(Schema.String),
  parent: Schema.NullOr(FoxReference),
});
export type FoxEntry = typeof FoxEntry.Type;

export const FoxFindInput = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optional(ThreadId),
  query: Schema.String.check(Schema.isMaxLength(200)),
  /** Also the tests that failed in this chat's last test run. */
  failed: Schema.optional(Schema.Boolean),
});
export type FoxFindInput = typeof FoxFindInput.Type;

export const FoxFindResult = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      path: Schema.String,
      line: PositiveInt,
      failed: Schema.Boolean,
    }),
  ),
});
export type FoxFindResult = typeof FoxFindResult.Type;

/** Names for the local decision model to choose from. */
export const FoxChooseInput = Schema.Struct({
  words: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  names: Schema.Array(Schema.String.check(Schema.isMaxLength(80))).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(30),
  ),
});
export type FoxChooseInput = typeof FoxChooseInput.Type;

/** How likely each name is meant, in the order asked; empty without a running model. */
export const FoxChooseResult = Schema.Struct({ likely: Schema.Array(Schema.Finite) });
export type FoxChooseResult = typeof FoxChooseResult.Type;

export const FoxReadResult = Schema.Struct({
  entries: Schema.Array(FoxEntry),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type FoxReadResult = typeof FoxReadResult.Type;

const workspaceInput = {
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  /** Run fox again even when an answer from the last seconds is at hand. */
  fresh: Schema.optionalKey(Schema.Boolean),
};

export const FoxReadyInput = Schema.Struct(workspaceInput);
export type FoxReadyInput = typeof FoxReadyInput.Type;
export const FoxRadarInput = Schema.Struct(workspaceInput);
export type FoxRadarInput = typeof FoxRadarInput.Type;
export const FoxMapInput = Schema.Struct({
  ...workspaceInput,
  /** A path, a symbol, or `diff` for the uncommitted change. */
  focus: Schema.optionalKey(FoxTarget),
});
export type FoxMapInput = typeof FoxMapInput.Type;
export const FoxWhyInput = Schema.Struct({
  ...workspaceInput,
  /** A symbol, a path or `path:line`. */
  target: FoxTarget,
  cursor: Schema.optionalKey(NonNegativeInt),
});
export type FoxWhyInput = typeof FoxWhyInput.Type;

const Version = Schema.Literal(1);
const NullableString = Schema.NullOr(Schema.String);
const Certainty = Schema.Literals(["certain", "guessed"]);
const Coverage = Schema.Struct({
  complete: Schema.Boolean,
  notes: Schema.Array(Schema.String),
});
/** Where the row opens in the workspace, set by the server. Null: show `path` without a link. */
const file = NullableString.pipe(Schema.withDecodingDefault(Effect.succeed(null)));

const agents = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    harness: Schema.String,
    role: NullableString,
    status: Schema.String,
    seen: Schema.String,
  }),
);
const checkoutFields = {
  /** Unique in one answer; `checkout` in a radar row names it. */
  name: Schema.String,
  branch: NullableString,
  worktree: NullableString,
  current: Schema.Boolean,
  dirty: Schema.Boolean,
  changedFiles: NonNegativeInt,
  agents,
};

const RadarSide = Schema.Struct({
  checkout: Schema.String,
  path: Schema.String,
  file,
  line: PositiveInt,
  change: Schema.Literals(["added", "removed", "signature", "body", "call"]),
  before: NullableString,
  after: NullableString,
  caller: NullableString,
});
export const FoxRadarRow = Schema.Struct({
  kind: Schema.Literals([
    "same_definition",
    "stale_call",
    "duplicate_definition",
    "changed_callee",
  ]),
  level: Schema.Literals(["conflict", "risk"]),
  certainty: Certainty,
  definition: Schema.String,
  git: Schema.NullOr(Schema.Literals(["clean", "conflict"])),
  left: RadarSide,
  right: RadarSide,
});
export type FoxRadarRow = typeof FoxRadarRow.Type;

export const FoxRadarResult = Schema.Struct({
  version: Version,
  project: Schema.String,
  checkouts: Schema.Array(Schema.Struct({ ...checkoutFields, head: Schema.String })),
  rows: Schema.Array(FoxRadarRow),
  conflicts: NonNegativeInt,
  risks: NonNegativeInt,
  coverage: Coverage,
});
export type FoxRadarResult = typeof FoxRadarResult.Type;

const ReadyStatus = Schema.Literals([
  "passed",
  "failed",
  "warning",
  "not_run",
  "not_needed",
  "unknown",
]);
/** Null when fox could not read that part. */
const Count = Schema.NullOr(NonNegativeInt);
export const FoxReadyResult = Schema.Struct({
  version: Version,
  state: Schema.Literals(["ready", "blocked", "unproven"]),
  branch: NullableString,
  head: NullableString,
  tree: NullableString,
  /** Null when Git gave no tree id. */
  dirty: Schema.NullOr(Schema.Boolean),
  base: NullableString,
  baseRef: NullableString,
  callers: Schema.Struct({
    status: ReadyStatus,
    changed: Count,
    untouched: Count,
    guessed: Count,
    rows: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        file,
        line: PositiveInt,
        caller: NullableString,
        targets: Schema.Array(Schema.String),
      }),
    ),
  }),
  radar: Schema.Struct({
    status: ReadyStatus,
    checkouts: Count,
    conflicts: Count,
    risks: Count,
    rows: Schema.Array(FoxRadarRow),
  }),
  tests: Schema.Struct({
    status: ReadyStatus,
    selected: Count,
    certain: Count,
    complete: Schema.Boolean,
    at: NullableString,
  }),
  notes: Schema.Struct({
    status: ReadyStatus,
    stale: Count,
    rows: Schema.Array(
      Schema.Struct({ path: Schema.String, file, line: PositiveInt, text: Schema.String }),
    ),
  }),
  next: Schema.Array(Schema.Struct({ why: Schema.String, command: NullableString })),
  coverage: Coverage,
});
export type FoxReadyResult = typeof FoxReadyResult.Type;

export const FoxMapResult = Schema.Struct({
  version: Version,
  project: Schema.String,
  focus: NullableString,
  /** Fox lists only the first modules; this counts all of them. */
  modulesTotal: NonNegativeInt,
  modules: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      files: NonNegativeInt,
      symbols: NonNegativeInt,
      rank: Schema.Finite,
    }),
  ),
  edges: Schema.Array(
    Schema.Struct({
      from: Schema.String,
      to: Schema.String,
      calls: NonNegativeInt,
      certain: NonNegativeInt,
    }),
  ),
  symbols: Schema.Array(
    Schema.Struct({
      handle: Schema.String,
      name: Schema.String,
      kind: Schema.String,
      path: Schema.String,
      file,
      line: PositiveInt,
      rank: Schema.Finite,
      module: Schema.String,
    }),
  ),
  checkouts: Schema.Array(
    Schema.Struct({
      ...checkoutFields,
      modules: Schema.Array(Schema.Struct({ id: Schema.String, files: NonNegativeInt })),
    }),
  ),
  coverage: Coverage,
  stale: Schema.Boolean,
});
export type FoxMapResult = typeof FoxMapResult.Type;

export const FoxWhyResult = Schema.Struct({
  version: Version,
  target: Schema.Struct({
    handle: NullableString,
    name: Schema.String,
    path: Schema.String,
    file,
    line: PositiveInt,
    endLine: NonNegativeInt,
  }),
  events: Schema.Array(
    Schema.Struct({
      at: NullableString,
      kind: Schema.Literals(["commit", "session", "decision", "handoff", "note", "doc"]),
      /** A commit id or a Fox handle. */
      id: Schema.String,
      title: Schema.String,
      detail: NullableString,
      match: Schema.Literals(["symbol", "file"]),
      /** An inference from the commit's time and files: show it as likely. */
      session: Schema.NullOr(
        Schema.Struct({ handle: Schema.String, title: Schema.String, harness: Schema.String }),
      ),
    }),
  ),
  coverage: Coverage,
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type FoxWhyResult = typeof FoxWhyResult.Type;

/** What one agent gets from Fox in its next session, and why. */
export const FoxAgent = Schema.Struct({
  instanceId: ProviderInstanceId,
  /**
   * `fox`: Fox supplies fox-db. `settings`: a server in Fox's own list runs it. `own`: the agent's
   * configuration has it. `broken`: it did not answer, so the agent runs without it. `away`: its
   * folder is on a drive that is not connected. `external`: the agent runs on a server that Fox did
   * not start, so Fox adds nothing.
   */
  foxdb: Schema.Literals([
    "fox",
    "hints",
    "settings",
    "own",
    "off",
    "missing",
    "broken",
    "away",
    "external",
  ]),
  /**
   * `other-pack`: `skillPack` is active in the agent, so Fox leaves its own skills out.
   * `unsupported`: Fox could not write its skills, so the agent runs without them.
   */
  skills: Schema.Literals(["fox", "own", "off", "other-pack", "unsupported", "external"]),
  skillPack: Schema.optionalKey(Schema.String),
  skillOrder: Schema.optionalKey(Schema.Literals(["fox-first", "only-pack", "both"])),
});
export type FoxAgent = typeof FoxAgent.Type;
