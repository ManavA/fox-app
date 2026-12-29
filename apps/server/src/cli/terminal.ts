import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import { isWaitCondition, TerminalCliResult } from "../terminal/CliProtocol.ts";
import { DurationFromString, authLocationFlags } from "./config.ts";
import {
  jsonFlag,
  printJson,
  reportThreadErrors,
  ThreadUsageError,
  withThreadTools,
  type ThreadTools,
} from "./thread.ts";

const common = {
  ...authLocationFlags,
  json: jsonFlag,
  thread: Flag.String("thread").pipe(
    Flag.optional,
    Flag.withDescription("Thread ID. Defaults to this terminal's thread."),
  ),
};
const id = Argument.String("id").pipe(Argument.withDescription("Terminal ID."));
const call = (tools: ThreadTools, input: Record<string, unknown>) =>
  tools.call("t3_terminal_cli", input, TerminalCliResult);

const childContext = Effect.map(HostProcess.Environment, (env) => ({
  threadId: env.FOX_TERMINAL_ID ? env.T3CODE_THREAD_ID : undefined,
  terminalId: env.FOX_TERMINAL_ID,
  projectRoot: env.T3CODE_PROJECT_ROOT,
  baseDir: env.FOX_TERMINAL_BASE_DIR,
  devUrl: env.FOX_TERMINAL_DEV_URL,
}));

type Common = {
  readonly baseDir: Option.Option<string>;
  readonly devUrl: Option.Option<URL>;
  readonly thread: Option.Option<string>;
  readonly json: boolean;
};

const run = Effect.fn("cli.terminal.run")(function* <A, E, R>(
  flags: Common,
  input: Readonly<Record<string, unknown>>,
  handle: (tools: ThreadTools, target: Record<string, unknown>) => Effect.Effect<A, E, R>,
) {
  const context = yield* childContext;
  const threadId =
    input.all === true ? undefined : (Option.getOrUndefined(flags.thread) ?? context.threadId);
  if (input.all === true && Option.isSome(flags.thread)) {
    return yield* new ThreadUsageError({ detail: "Pass --thread or --all." });
  }
  if (threadId === undefined && input.all !== true) {
    return yield* new ThreadUsageError({
      detail: "Pass --thread or run this in a Fox terminal.",
    });
  }
  const devUrl =
    context.devUrl === undefined ? Option.none() : Option.some(new URL(context.devUrl));
  const location =
    Option.isSome(flags.baseDir) || Option.isSome(flags.devUrl)
      ? flags
      : { ...flags, baseDir: Option.fromUndefinedOr(context.baseDir), devUrl };
  return yield* withThreadTools(
    { ...location, localTerminal: true, clientLabel: "fox-app terminal cli" },
    (tools) =>
      handle(tools, {
        ...input,
        ...(threadId === undefined ? {} : { threadId }),
        ...(context.threadId === undefined ? {} : { callerThreadId: context.threadId }),
        ...(context.terminalId !== undefined && context.threadId === threadId
          ? {
              from: context.terminalId,
              ...(context.projectRoot === undefined ? {} : { projectRoot: context.projectRoot }),
            }
          : {}),
      }),
  );
}, reportThreadErrors);

const execute = (
  flags: Common,
  input: Record<string, unknown>,
  plain?: (result: typeof TerminalCliResult.Type) => Effect.Effect<void>,
) =>
  run(flags, input, (tools, target) =>
    Effect.gen(function* () {
      const result = yield* call(tools, target);
      if (flags.json) yield* printJson(result);
      else if (plain) yield* plain(result);
    }),
  ).pipe(reportThreadErrors);

class WaitTimeout extends Schema.TaggedError<WaitTimeout>()("TerminalWaitTimeout", {}) {
  override readonly [Runtime.errorReported] = false;
  override readonly [Runtime.errorExitCode] = 2;
}
class TerminalEnded extends Schema.TaggedError<TerminalEnded>()("TerminalEnded", {}) {
  override readonly [Runtime.errorReported] = false;
  override readonly [Runtime.errorExitCode] = 3;
}

const whoami = Command.make("whoami", { json: jsonFlag }, ({ json }) =>
  Effect.gen(function* () {
    const { threadId, terminalId } = yield* childContext;
    if (threadId === undefined || terminalId === undefined) {
      return yield* new ThreadUsageError({ detail: "Run this in a Fox terminal." });
    }
    yield* json ? printJson({ threadId, terminalId }) : Console.log(`${threadId}\t${terminalId}`);
  }).pipe(reportThreadErrors),
).pipe(Command.withDescription("Print this terminal's thread and terminal IDs."));

const list = Command.make(
  "list",
  {
    ...common,
    all: Flag.Boolean("all").pipe(
      Flag.withDescription("List terminals in every thread."),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    execute(flags, { action: "list", all: flags.all }, ({ terminals }) =>
      Effect.forEach(
        terminals ?? [],
        (terminal) =>
          Console.log(
            [
              ...(flags.all ? [terminal.threadId] : []),
              terminal.terminalId,
              terminal.name,
              terminal.program ?? "",
              terminal.cwd,
              terminal.state,
              terminal.message ?? "",
            ].join("\t"),
          ),
        { discard: true },
      ),
    ),
).pipe(Command.withDescription("List terminals and their states."));

const open = Command.make(
  "open",
  {
    ...common,
    split: Flag.Literals("split", ["right", "down"]).pipe(Flag.optional),
    name: Flag.String("name").pipe(Flag.optional),
    cwd: Flag.String("cwd").pipe(Flag.optional),
    command: Argument.String("command").pipe(Argument.variadic()),
  },
  (flags) =>
    execute(
      flags,
      {
        action: "open",
        command: flags.command,
        split: Option.getOrUndefined(flags.split),
        name: Option.getOrUndefined(flags.name),
        cwd: Option.getOrUndefined(flags.cwd),
      },
      ({ terminalId }) => Console.log(terminalId),
    ),
).pipe(Command.withDescription("Open a terminal. Pass the program and arguments after --."));

const send = Command.make(
  "send",
  {
    ...common,
    id,
    text: Argument.String("text").pipe(Argument.optional),
    key: Flag.String("key").pipe(Flag.optional),
    enter: Flag.Boolean("enter").pipe(
      Flag.withDescription("Press Enter after the text."),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    execute(flags, {
      action: "send",
      terminalId: flags.id,
      text: Option.getOrUndefined(flags.text),
      key: Option.getOrUndefined(flags.key)?.toLowerCase().replace("+", "-"),
      enter: flags.enter,
    }),
).pipe(Command.withDescription("Type one block of text or press a key."));

const read = Command.make(
  "read",
  {
    ...common,
    id,
    lines: Flag.Int("lines").pipe(Flag.optional),
  },
  (flags) =>
    execute(
      flags,
      {
        action: "read",
        terminalId: flags.id,
        lines: Option.getOrUndefined(flags.lines),
      },
      ({ output }) => Console.log(output ?? ""),
    ),
).pipe(Command.withDescription("Print terminal output as plain text."));

const decodeTimeout = Schema.decodeEffect(DurationFromString);

const wait = Command.make(
  "wait",
  {
    ...common,
    id,
    conditions: Flag.String("for"),
    timeout: Flag.String("timeout").pipe(Flag.withDefault("10m")),
  },
  (flags) =>
    Effect.gen(function* () {
      const conditions = flags.conditions.split(",").map((condition) => condition.trimStart());
      if (!conditions.every(isWaitCondition)) {
        return yield* new ThreadUsageError({
          detail: "Pass idle, needs-you, done, failed, exit or text:PATTERN to --for.",
        });
      }
      const timeout = yield* decodeTimeout(flags.timeout).pipe(
        Effect.mapError(
          (cause) => new ThreadUsageError({ detail: "Pass a timeout such as 30s or 10m.", cause }),
        ),
      );
      const milliseconds = Duration.toMillis(timeout);
      if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
        return yield* new ThreadUsageError({ detail: "Pass a finite, positive timeout." });
      }
      return yield* run(
        flags,
        { action: "wait", terminalId: flags.id, conditions },
        (tools, target) =>
          Effect.gen(function* () {
            const { reason } = yield* call(tools, {
              ...target,
              timeoutMs: Math.ceil(milliseconds),
            });
            if (flags.json) yield* printJson({ terminalId: flags.id, reason });
            else yield* Console.log(reason);
            if (reason === "timeout") return yield* new WaitTimeout();
            if (reason === "ended") return yield* new TerminalEnded();
          }),
      );
    }).pipe(reportThreadErrors),
).pipe(
  Command.withDescription("Wait for a state, exit, or text. Separate conditions with commas."),
);

const rename = Command.make("rename", { ...common, id, name: Argument.String("name") }, (flags) =>
  execute(flags, { action: "rename", terminalId: flags.id, name: flags.name }),
).pipe(Command.withDescription("Rename a terminal."));
const focus = Command.make("focus", { ...common, id }, (flags) =>
  execute(flags, { action: "focus", terminalId: flags.id }),
).pipe(Command.withDescription("Focus a terminal in Fox."));
const close = Command.make(
  "close",
  {
    ...common,
    id,
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Close it while a program is running."),
      Flag.withDefault(false),
    ),
  },
  (flags) => execute(flags, { action: "close", terminalId: flags.id, force: flags.force }),
).pipe(Command.withDescription("Close a terminal. Use --force if a program is running."));

export const terminalCommand = Command.make("terminal").pipe(
  Command.withDescription("Control terminals on the running Fox server."),
  Command.withSubcommands([whoami, list, open, send, read, wait, rename, focus, close]),
);
