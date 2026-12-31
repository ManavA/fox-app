import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Beside the database: which Fox last opened it, and which others have. */
export const DATABASE_USE_FILE = "last-used-by.json";
const MAX_OTHERS = 8;

const Version = Schema.String.check(
  Schema.isPattern(/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][0-9A-Za-z.+-]{1,64})?$/),
);
const Place = Schema.String.check(Schema.isMaxLength(4096));

const DatabaseUser = Schema.Struct({
  version: Version,
  app: Place,
  migrationHead: Schema.Int,
  openedAt: Schema.String,
  /** The head before this version changed the database. */
  upgradedFrom: Schema.optional(Schema.Int),
});
export type DatabaseUser = typeof DatabaseUser.Type;

const DatabaseUse = Schema.Struct({
  format: Schema.Literal(1),
  last: Schema.optional(DatabaseUser),
  others: Schema.Array(DatabaseUser),
  /** A version that began to change the database and has not run well since. */
  unfinished: Schema.optional(
    Schema.Struct({
      version: Version,
      app: Place,
      migrationHead: Schema.Int,
      from: Schema.Int,
      startedAt: Schema.String,
    }),
  ),
});
export type DatabaseUse = typeof DatabaseUse.Type;

const decodeUse = Schema.decodeUnknownOption(Schema.fromJsonString(DatabaseUse));
const encodeUse = Schema.encodeSync(Schema.fromJsonString(DatabaseUse));

const EMPTY: DatabaseUse = { format: 1, others: [] };

/** A missing or damaged note says nothing. */
export const parseDatabaseUse = (text: string | undefined): DatabaseUse =>
  text === undefined ? EMPTY : Option.getOrElse(decodeUse(text), () => EMPTY);

export const formatDatabaseUse = (use: DatabaseUse) => `${encodeUse(use)}\n`;

/** `settled` is false while a server that was only just ready could still stop on its own. */
export function withGoodStart(
  use: DatabaseUse,
  user: Omit<DatabaseUser, "upgradedFrom">,
  settled = true,
) {
  const { last, unfinished } = use;
  const upgradedFrom =
    unfinished?.version === user.version
      ? unfinished.from
      : last?.version === user.version
        ? last.upgradedFrom
        : undefined;
  const others = [...(last === undefined ? [] : [last]), ...use.others]
    .filter(({ app }) => app !== user.app)
    .filter(({ app }, index, all) => all.findIndex((other) => other.app === app) === index)
    .slice(0, MAX_OTHERS);
  return {
    format: 1,
    last: { ...user, ...(upgradedFrom === undefined ? {} : { upgradedFrom }) },
    others,
    ...(settled || unfinished === undefined ? {} : { unfinished }),
  } satisfies DatabaseUse;
}

export function withUpgradeStarted(
  use: DatabaseUse,
  upgrade: NonNullable<DatabaseUse["unfinished"]>,
): DatabaseUse {
  // A start that was cut off resumes from a head in between. The copy is from the first one.
  const from =
    use.unfinished?.version === upgrade.version
      ? Math.min(use.unfinished.from, upgrade.from)
      : upgrade.from;
  return { ...use, unfinished: { ...upgrade, from } };
}

export const NewerDatabase = Schema.Struct({
  databaseHead: Schema.Int,
  /** The name of the newest step in the data, for the details. */
  databaseStep: Schema.optional(Schema.String),
  buildHead: Schema.Int,
  /** The Fox that last opened or changed the data, when it left a note. */
  version: Schema.optional(Version),
  app: Schema.optional(Place),
  /** `version` changed the data and never started well. */
  failed: Schema.optional(Schema.Boolean),
  /** The newest copy from before an update that this Fox can open. */
  copy: Schema.optional(Schema.Struct({ path: Place, savedAt: Schema.String })),
});
export type NewerDatabase = typeof NewerDatabase.Type;

const NEWER_LINE = "Newer data: ";
const decodeNewer = Schema.decodeUnknownOption(Schema.fromJsonString(NewerDatabase));
const encodeNewer = Schema.encodeSync(Schema.fromJsonString(NewerDatabase));

/** The line that the server prints before exit 76 and the apps read back. */
export const formatNewerDatabase = (newer: NewerDatabase) => `${NEWER_LINE}${encodeNewer(newer)}`;

export function parseNewerDatabase(output: string): NewerDatabase | undefined {
  const start = output.lastIndexOf(NEWER_LINE);
  if (start === -1) return undefined;
  return Option.getOrUndefined(
    decodeNewer(
      output
        .slice(start + NEWER_LINE.length)
        .split(/\r?\n/, 1)[0]!
        .trim(),
    ),
  );
}

/** The output that a person reads, without the line for the apps. */
export const withoutNewerDatabase = (output: string) =>
  output
    .split("\n")
    .filter((line) => !line.startsWith(NEWER_LINE))
    .join("\n");

const stepDetails = ({
  databaseHead,
  databaseStep,
  buildHead,
}: Pick<NewerDatabase, "databaseHead" | "databaseStep" | "buildHead">) =>
  `Details: the data is at step ${databaseHead}${databaseStep === undefined ? "" : `_${databaseStep}`}, and this version knows the steps up to ${buildHead}.`;

/** What the command line and the background service say. The windows have their own translated copy. */
export const newerDatabaseMessage = (
  newer: Pick<NewerDatabase, "version" | "failed" | "databaseHead" | "databaseStep" | "buildHead">,
  thisVersion: string,
) =>
  [
    newer.version === undefined
      ? `Your chats were last opened with a newer Fox. This is the older Fox ${thisVersion}.`
      : `Your chats were last opened with Fox ${newer.version}. This is the older Fox ${thisVersion}.`,
    "Your chats are safe.",
    newer.failed === true
      ? `Fox ${newer.version} did not finish its start. Run \`fox-app update\` to get a later one.`
      : "Open the newer Fox, or run `fox-app update` to get it here.",
    stepDetails(newer),
  ].join("\n");

/** Why an update does not go to a version that is older than the data. */
export const olderTargetMessage = (
  newer: Pick<NewerDatabase, "version" | "databaseHead" | "databaseStep" | "buildHead">,
  target: string,
) =>
  [
    newer.version === undefined
      ? "Your chats were last opened with a newer Fox."
      : `Your chats were last opened with Fox ${newer.version}.`,
    `Fox ${target} is older and cannot open them. Nothing was changed. Choose a newer version.`,
    stepDetails(newer),
  ].join(" ");
