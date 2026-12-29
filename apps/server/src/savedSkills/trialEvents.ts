import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/** What an agent did in one run, in order. It is used to judge a run and is never saved. */
export interface AgentSteps {
  readonly steps: ReadonlyArray<{ readonly command: string } | { readonly edited: true }>;
  /** Its changes to the files, as a Git diff without context. */
  readonly diff: string;
}

/** The agent's part of a run. */
export interface AgentRun {
  /** Its time limit ended it, so nobody knows how many tokens it used. */
  readonly timedOut: boolean;
  readonly tokens?: number;
  readonly seconds: number;
  readonly steps: AgentSteps["steps"];
}

const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({
        type: Schema.Literal("item.completed"),
        item: Schema.Union([
          Schema.Struct({
            type: Schema.Literal("command_execution"),
            command: Schema.String,
          }),
          Schema.Struct({ type: Schema.Literal("file_change") }),
        ]),
      }),
      Schema.Struct({
        type: Schema.Literal("turn.completed"),
        usage: Schema.Struct({ input_tokens: Schema.Number, output_tokens: Schema.Number }),
      }),
    ]),
  ),
);

/** `/bin/bash -lc 'pytest'` is what Codex reports for `pytest`. It can mix both kinds of quotes. */
function withoutShell(command: string) {
  const inner = /^\S*sh -l?c (['"][\s\S]*)$/u.exec(command)?.[1];
  return (
    inner?.replace(
      /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])/gu,
      (_, single?: string, double?: string, escaped?: string) =>
        single ?? double?.replace(/\\(["\\$`])/gu, "$1") ?? escaped ?? "",
    ) ?? command
  );
}

/** Reads the lines of `codex exec --json` as they come. */
export function readEvents() {
  let rest = "";
  let tokens: number | undefined;
  const steps: Array<AgentSteps["steps"][number]> = [];
  return {
    add: (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const event = Option.getOrUndefined(decodeEvent(line));
        if (event?.type === "turn.completed") {
          // Cached input counts in full: whether a cache was warm says nothing about the rule.
          tokens = (tokens ?? 0) + event.usage.input_tokens + event.usage.output_tokens;
        } else if (event?.item.type === "command_execution") {
          steps.push({ command: withoutShell(event.item.command) });
        } else if (event) {
          steps.push({ edited: true });
        }
      }
    },
    result: () => ({ ...(tokens === undefined ? {} : { tokens }), steps }),
  };
}

const MAX_NEW_FILE = 262_144;

/** All changes in a checkout, with new files as added lines. */
export const agentDiff = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  git: (cwd: string, args: readonly string[]) => Effect.Effect<string | undefined>,
  cwd: string,
  status: string,
) {
  const changed = yield* git(cwd, ["diff", "-U0", "--no-ext-diff", "--no-textconv", "HEAD"]);
  const added = yield* Effect.forEach(
    status.split("\0").filter((item) => item.startsWith("?? ")),
    Effect.fnUntraced(
      function* (item) {
        const file = path.join(cwd, item.slice(3));
        // Only plain files: a link could lead out of the checkout.
        const plain =
          (yield* fs.realPath(file)) === file && (yield* fs.stat(file)).size <= MAX_NEW_FILE;
        if (!plain) return "";
        const text = yield* fs.readFileString(file);
        return `+++ b/${item.slice(3)}\n${text.replace(/^/gmu, "+")}\n`;
      },
      Effect.orElseSucceed(() => ""),
    ),
  );
  return [changed ?? "", ...added].join("\n");
});
