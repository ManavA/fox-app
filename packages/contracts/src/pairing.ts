import * as Schema from "effect/Schema";

import { EnvironmentId, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ExecutionEnvironmentPlatformOs } from "./environment.ts";

/** Raised only when an older partner would do the wrong thing. */
export const PAIRING_PROTOCOL = 1;

/** No resolver ever answers for it, so what is meant for a paired computer cannot go elsewhere. */
export const PAIR_HOST_SUFFIX = ".fox-pair.invalid";

/** Whether a link's address stands for a paired computer, wherever that one is right now. */
export const isPairAddress = (url: string): boolean =>
  URL.parse(url)?.hostname.endsWith(PAIR_HOST_SUFFIX) === true;

/**
 * What a paired computer may do on the other one. `workers` runs agents that edit files by
 * themselves and ask for the rest; `full-access` runs them as the person.
 */
export const PairAccess = Schema.Literals(["memory", "workers", "full-access"]);
export type PairAccess = typeof PairAccess.Type;

export const pairAccessRank = (access: PairAccess) => PairAccess.literals.indexOf(access);

export const PairComputer = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  os: ExecutionEnvironmentPlatformOs,
  version: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
});
export type PairComputer = typeof PairComputer.Type;

export const PairedComputer = Schema.Struct({
  ...PairComputer.fields,
  /** What it may do here. */
  access: PairAccess,
  /** What this computer may do there, as it said last. */
  theirAccess: PairAccess,
  /** The person here lets this computer's agents start work there. Its own word does not. */
  sendsWork: Schema.Boolean,
  /**
   * Its person may answer there for the workers it started here. Absent on a server from before
   * that.
   */
  answersWork: Schema.optionalKey(Schema.Boolean),
  /** The name it had when the person paired it. */
  pairedAs: Schema.String,
  /** `removed`: it answers, but no longer knows this computer. */
  status: Schema.Literals(["on", "off", "removed", "other_version"]),
  /** It is on because it reaches this computer, but this computer cannot reach it. */
  oneWay: Schema.optionalKey(Schema.Boolean),
  /** macOS seems to keep Fox on this computer off the local network. */
  localNetworkBlocked: Schema.optionalKey(Schema.Boolean),
  pairedAt: Schema.DateTimeUtc,
  lastSeenAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type PairedComputer = typeof PairedComputer.Type;

export const PairingFailureReason = Schema.Literals([
  "disabled",
  /** Another pairing is under way here. */
  "busy",
  /** The address is no private address of another computer. */
  "address",
  "unreachable",
  /** macOS seems to keep Fox on this computer off the local network. */
  "local_network",
  /** It answers, but shows no code. */
  "no_code",
  "wrong_code",
  /** The code ran out, was used, or took too many wrong tries. */
  "code_ended",
  "declined",
  "self",
  /** One of the two speaks an older pairing protocol; `older` names it. */
  "needs_update",
  "unknown_computer",
  "network",
  /** The relay's address is not one that Fox may use. */
  "relay_address",
  "storage",
]);
export type PairingFailureReason = typeof PairingFailureReason.Type;

const pairingFailure = {
  reason: PairingFailureReason,
  /** Tries left after a wrong code. */
  triesLeft: Schema.optionalKey(Schema.Int),
  /** The computer that needs an update; absent when it is this one. */
  older: Schema.optionalKey(Schema.String),
};

export class PairingError extends Schema.TaggedError<PairingError>()("PairingError", {
  ...pairingFailure,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `Pairing failed (${this.reason}).`;
  }
}

export const PairingStep = Schema.Union([
  Schema.Struct({ step: Schema.Literal("idle") }),
  Schema.Struct({
    step: Schema.Literal("code"),
    code: Schema.String,
    /** Where this computer answers, for a person who has to type it. */
    addresses: Schema.Array(Schema.String),
    expiresAt: Schema.DateTimeUtc,
  }),
  Schema.Struct({
    step: Schema.Literal("confirm"),
    other: PairComputer,
    digits: Schema.String,
    /** This computer showed the code, so it decides last. */
    showedCode: Schema.Boolean,
    /** What the other person asked for; null until they confirmed. */
    asked: Schema.NullOr(PairAccess),
    confirmed: Schema.Boolean,
    /** This computer already knows one with that id and another key. */
    replaces: Schema.Boolean,
    /** A link that the person made another way already goes to one with that id. */
    linked: Schema.Boolean,
    expiresAt: Schema.DateTimeUtc,
  }),
  Schema.Struct({ step: Schema.Literal("paired"), environmentId: EnvironmentId }),
  Schema.Struct({ step: Schema.Literal("failed"), ...pairingFailure }),
]);
export type PairingStep = typeof PairingStep.Type;

/** The way to paired computers on other networks. The invite word itself never leaves the server. */
export const PairingRelay = Schema.Struct({
  on: Schema.Boolean,
  address: Schema.String,
  hasWord: Schema.Boolean,
  state: Schema.Literals([
    /** Not wanted, or nothing uses it. */
    "off",
    "connecting",
    /** Connected, but no paired computer is. */
    "alone",
    "connected",
    "paused",
    "word_needed",
    "word_refused",
    /** Another Fox with this computer's key took its place. */
    "replaced",
    /** The other computer ended the pair. */
    "ended",
  ]),
  /** When it goes on after a pause. */
  until: Schema.NullOr(Schema.DateTimeUtc),
  /** Set when a browser in another network can come in this way too. */
  browsers: Schema.optionalKey(Schema.Literal(true)),
  /** Set when they could, once it is on. Then the switch is of use without a paired computer. */
  browserPage: Schema.optionalKey(Schema.Literal(true)),
});
export type PairingRelay = typeof PairingRelay.Type;

/** What is left out stays. Another address forgets the word. */
export const PairingRelayInput = Schema.Struct({
  on: Schema.optionalKey(Schema.Boolean),
  address: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  word: Schema.optionalKey(
    Schema.RedactedFromValue(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  ),
});
export type PairingRelayInput = typeof PairingRelayInput.Type;

/**
 * How a browser in another network reaches this computer: the QR opens `page` with `relay` and
 * the rest behind `#`. Null when that does not work, and `why` says what a person can do about it.
 */
export const BrowserLinkOffer = Schema.Struct({
  way: Schema.NullOr(
    Schema.Struct({
      relay: Schema.String,
      secret: Schema.String,
      door: Schema.String,
      computer: Schema.String,
      page: Schema.String,
    }),
  ),
  why: Schema.optionalKey(
    Schema.Literals([
      "off",
      /** The relay wants an invite word, or refused the one it got. */
      "word",
      /** This computer has all the browsers it takes. */
      "full",
      /** The relay asked to wait, mostly because a daily limit is reached. */
      "limit",
      "unreachable",
    ]),
  ),
});
export type BrowserLinkOffer = typeof BrowserLinkOffer.Type;
export const BrowserLinkInput = Schema.Struct({ pairingLinkId: TrimmedNonEmptyString });
/** Whether a device has used the code on show. After that the code is of no use to another one. */
export const BrowserLinkProgress = Schema.Literals(["waiting", "connecting", "used"]);
export type BrowserLinkProgress = typeof BrowserLinkProgress.Type;

export const PairingSnapshot = Schema.Struct({
  step: PairingStep,
  computers: Schema.Array(PairedComputer),
  /** Absent on a server that knows no relay. */
  relay: Schema.optionalKey(PairingRelay),
});
export type PairingSnapshot = typeof PairingSnapshot.Type;

/** Computers that show a code now. Any device can claim a name here; the code proves which it is. */
export const NearbyComputer = Schema.Struct({ computer: PairComputer, address: Schema.String });
export type NearbyComputer = typeof NearbyComputer.Type;

export const PairingJoinInput = Schema.Struct({
  code: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** `address` or `address:port` of the computer that shows the code. */
  address: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type PairingJoinInput = typeof PairingJoinInput.Type;

export const PairingConfirmInput = Schema.Struct({ access: PairAccess });
export const PairedComputerInput = Schema.Struct({ environmentId: EnvironmentId });
export const PairedComputerAccessInput = Schema.Struct({
  environmentId: EnvironmentId,
  access: PairAccess,
});
export const PairedComputerWorkInput = Schema.Struct({
  environmentId: EnvironmentId,
  sendsWork: Schema.Boolean,
});
export const PairedComputerAnswersInput = Schema.Struct({
  environmentId: EnvironmentId,
  answersWork: Schema.Boolean,
});
export const PairedComputerRemoveResult = Schema.Struct({
  /** Whether the other computer heard of it. */
  toldThere: Schema.Boolean,
});

/** Why fox-db on this computer cannot share notes. */
export const MemorySyncFailureReason = Schema.Literals([
  "missing",
  /** It has no such command yet. */
  "old",
  /** An agent started Fox, and fox-db takes this from a person only. */
  "agent",
  /** Another project here already goes with that one. */
  "matched",
  /** The two fox-db versions write different packets. */
  "versions",
  "unknown_project",
  "failed",
]);
export type MemorySyncFailureReason = typeof MemorySyncFailureReason.Type;

export class MemorySyncError extends Schema.TaggedError<MemorySyncError>()("MemorySyncError", {
  reason: MemorySyncFailureReason,
}) {
  override get message(): string {
    return `Memory sync failed (${this.reason}).`;
  }
}

export const MemorySyncProblem = Schema.Literals([
  "unreachable",
  /** No project shares its notes there. */
  "off_there",
  /** Fox there cannot do this yet. */
  "old_fox_there",
  /** fox-db there is missing, too old or was refused. */
  "fox_db_there",
  "versions",
  "failed",
]);
export type MemorySyncProblem = typeof MemorySyncProblem.Type;

/** What another computer calls a project that matches none here. */
export const MemorySyncOffer = Schema.Struct({
  key: Schema.String.check(Schema.isPattern(/^k[\da-f]{32}$/)),
  label: Schema.String,
});

export const MemorySyncComputer = Schema.Struct({
  environmentId: EnvironmentId,
  syncing: Schema.Boolean,
  lastSyncAt: Schema.NullOr(Schema.DateTimeUtc),
  problem: Schema.NullOr(MemorySyncProblem),
  offers: Schema.Array(MemorySyncOffer),
});
export type MemorySyncComputer = typeof MemorySyncComputer.Type;

export const MemorySyncSnapshot = Schema.Struct({
  /** Null when fox-db here can share notes. */
  problem: Schema.NullOr(MemorySyncFailureReason),
  projects: Schema.Array(
    Schema.Struct({
      projectId: ProjectId,
      title: Schema.String,
      on: Schema.Boolean,
      /** Notes that stay here because they look private. */
      heldBack: Schema.Int,
    }),
  ),
  /** Whether notes that belong to no single project are shared too. */
  allProjects: Schema.Boolean,
  computers: Schema.Array(MemorySyncComputer),
});
export type MemorySyncSnapshot = typeof MemorySyncSnapshot.Type;

export const MemorySyncSetInput = Schema.Struct({
  /** Null for the notes that belong to no single project. */
  projectId: Schema.NullOr(ProjectId),
  on: Schema.Boolean,
});
export const MemorySyncConnectInput = Schema.Struct({
  key: MemorySyncOffer.fields.key,
  projectId: ProjectId,
});
