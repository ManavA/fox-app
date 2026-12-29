#!/usr/bin/env node
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Also fails on a text of two or
// more words that is still English in a locale catalog. Needs no GT credentials or network.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const APPS = ["apps/web", "apps/mobile", "apps/desktop"] as const;

const CATALOGS = "src/i18n/translations";

/** Names, and texts that are the same words in another language. Their variables are left out. */
const SAME_IN_ENGLISH = [
  "(detached HEAD)",
  "ACP Registry",
  "API token",
  "Backend + agents",
  "Choose Apps",
  "Cloud via",
  "Code & Diffs",
  "Conventional Commits",
  "DM Sans",
  "Detached HEAD",
  "Expo Simulators",
  "Face ID",
  "Fox Connect",
  "Git URL",
  "In Fox",
  "in T3 Code",
  "Linux/WSL",
  "Live Activities",
  "MCP URL",
  "MesloLGS NF",
  "Mini PC",
  "Name (optional)",
  "New York",
  "OpenCode (agent)",
  "Override System Protections",
  "Pull request",
  "Pull requests",
  "Rebase and merge",
  "Relay offline",
  "Relay online",
  "San Francisco",
  "Squash and merge",
  "System & App Protection Override",
  "T3 Code, Chats",
  "Tailscale HTTPS",
  "Webhook URL",
  "blob: byte",
  "blob: bytes",
];
const sameInEnglish = new Set(SAME_IN_ENGLISH.map((text) => text.toLowerCase()));

const joinBranches = (parts: ReadonlyArray<ReadonlyArray<string>>) =>
  Array.from({ length: Math.max(1, ...parts.map((part) => part.length)) }, (_, index) =>
    parts.map((part) => part[index] ?? part.at(-1) ?? "").join(""),
  );

/** The texts a catalog message can show, one per plural or select branch, without variables. */
function branchTexts(message: unknown): ReadonlyArray<string> {
  if (typeof message === "string") return [message];
  if (Array.isArray(message)) {
    return joinBranches(
      message.map((part) =>
        // Within a message, an array is a variable: [name] or [name, "plural", branches].
        Array.isArray(part)
          ? Predicate.isObject(part[2])
            ? Object.values(part[2]).flatMap(branchTexts)
            : [""]
          : branchTexts(part),
      ),
    );
  }
  if (!Predicate.isObject(message)) return [""];
  const element = message as { c?: unknown; d?: { b?: Record<string, unknown> } };
  return element.d?.b === undefined
    ? branchTexts(element.c)
    : Object.values(element.d.b).flatMap(branchTexts);
}

export function untranslatedEntries(
  english: Readonly<Record<string, unknown>>,
  translated: Readonly<Record<string, unknown>>,
) {
  return Object.entries(english).flatMap(([key, message]) => {
    if (JSON.stringify(message) !== JSON.stringify(translated[key])) return [];
    const text = branchTexts(message)
      .map((branch) =>
        branch
          .replace(/\s+/g, " ")
          .replace(/^[^\p{L}(]+|[^\p{L})]+$/gu, "")
          .trim(),
      )
      .find(
        (branch) =>
          (branch.match(/\p{L}{2,}/gu)?.length ?? 0) > 1 &&
          !sameInEnglish.has(branch.toLowerCase()),
      );
    return text === undefined ? [] : [{ key, text }];
  });
}

const decodeCatalog = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export const checkCatalogs = Effect.fn("i18nCheck")(function* (apps: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url));
  let failed = false;
  let drifted = false;
  let untranslated = false;

  const check = Effect.fnUntraced(function* (app: string) {
    const cwd = path.join(root, app);
    if (!(yield* fs.exists(path.join(cwd, "node_modules/gt/bin/main.js")))) {
      failed = true;
      yield* Console.error(
        `${app}: GT CLI is missing. Install this app's dependencies before checking catalogs.`,
      );
      return;
    }
    // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
    const gt = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make("node", ["node_modules/gt/bin/main.js", "generate", "--check"], {
            cwd,
          }),
        );
        const [output, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
          { concurrency: 2 },
        );
        return { output, exitCode };
      }),
    ).pipe(Effect.result);
    if (gt._tag === "Failure") {
      failed = true;
      yield* Console.error(`${app}: GT check did not complete: ${gt.failure.message}`);
    } else if (gt.success.exitCode !== 0) {
      failed = true;
      drifted = true;
      yield* Console.error(`${app}: catalog check failed\n${gt.success.output}`);
    }

    const catalogs = path.join(cwd, CATALOGS);
    const read = (file: string) =>
      fs.readFileString(path.join(catalogs, file)).pipe(Effect.flatMap(decodeCatalog));
    const english = yield* read("en.json");
    for (const file of (yield* fs.readDirectory(catalogs)).toSorted()) {
      if (!file.endsWith(".json") || file === "en.json") continue;
      for (const { key, text } of untranslatedEntries(english, yield* read(file))) {
        failed = true;
        untranslated = true;
        yield* Console.error(`${app}/${CATALOGS}/${file}: ${key} is still English: ${text}`);
      }
    }
  });
  yield* Effect.forEach(new Set(apps), check, { concurrency: "unbounded", discard: true });

  if (failed) {
    if (drifted) {
      yield* Console.error(
        "\nIf catalogs drifted, run `vp run i18n:generate` in the app and translate any new keys.",
      );
    }
    if (untranslated) {
      yield* Console.error(
        "\nTranslate the texts that are still English. Add a name that stays English to SAME_IN_ENGLISH in scripts/i18n-check.ts.",
      );
    }
    yield* Effect.sync(() => (process.exitCode = 1));
  } else {
    yield* Console.log(`i18n catalogs match the source in ${apps.join(", ")}.`);
  }
});

const command = Command.make(
  "i18n-check",
  {
    apps: Argument.Literals("app", APPS).pipe(
      Argument.withDescription("Apps to check. Defaults to all of them."),
      Argument.variadic(),
    ),
  },
  ({ apps }) => checkCatalogs(apps.length > 0 ? apps : APPS),
).pipe(Command.withDescription("Check that committed GT catalogs match the source."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
