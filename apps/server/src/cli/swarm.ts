import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { Swarm, SwarmSendFailure, type SwarmTask } from "@t3tools/contracts/swarm";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { AGENT_THREAD_ENV } from "../preview/PortScanner.ts";
import { TERMINAL_ENV } from "../superAgent/AgentPrograms.ts";
import { SwarmWorkerRow } from "../mcp/toolkits/swarm/tools.ts";
import { projectLocationFlags } from "./config.ts";
import {
  jsonFlag,
  printJson,
  reportThreadErrors,
  type ThreadTools,
  ThreadUsageError,
  withThreadTools,
} from "./thread.ts";

const GroupResult = Schema.Struct({
  swarms: Schema.Array(Swarm),
  running: Schema.optional(Schema.Int),
  limit: Schema.optional(Schema.Int),
});
const WorkersResult = Schema.Struct({ workers: Schema.Array(SwarmWorkerRow) });

const WAITS_FOR = {
  limit: "a free place",
  memory: "more free memory",
  machine: "a machine",
} as const;

const printGroup = Effect.fn("cli.swarm.printGroup")(function* (swarm: Swarm) {
  const counts = Object.entries(swarm.counts).flatMap(([state, count]) =>
    count === 0 ? [] : [`${count} ${state}`],
  );
  yield* Console.log(`${swarm.swarmId}  ${swarm.title}  ${counts.join(", ")}`);
  if (swarm.waitingFor !== null) {
    yield* Console.log(`  Queued workers wait for ${WAITS_FOR[swarm.waitingFor]}.`);
  }
  for (const worker of swarm.workers) {
    yield* Console.log(
      `${"  ".repeat(worker.depth)}${worker.state.padEnd(7)}  ${worker.workerId}  ${worker.title}${
        worker.provider === null ? "" : `  (${worker.provider})`
      }${
        worker.environmentId === swarm.environmentId
          ? ""
          : `  on ${worker.machine?.label ?? worker.environmentId}`
      }${worker.disconnected === true ? " (not connected)" : ""}${
        worker.wantedModel === undefined
          ? ""
          : `  runs ${worker.model}, ${worker.wantedModel} was not ready there`
      }${
        worker.hooksNotRun === undefined
          ? ""
          : `  commit hooks not run: ${worker.hooksNotRun.join(", ")}`
      }${worker.notSigned === true ? "  commits not signed" : ""}${worker.reason === null ? "" : `  ${worker.reason}`}`,
    );
    if (worker.lastLine !== null) {
      yield* Console.log(`${"  ".repeat(worker.depth + 1)}${worker.lastLine}`);
    }
  }
});

const printResult = (result: typeof GroupResult.Type, json: boolean) =>
  json ? printJson(result) : Effect.forEach(result.swarms, printGroup, { discard: true });

const common = { ...projectLocationFlags, json: jsonFlag };
const groupArgument = Argument.String("group").pipe(Argument.withDescription("Group id."));
const workerArgument = Argument.String("worker").pipe(Argument.withDescription("Worker id."));

const call = <S extends Schema.Decoder<unknown>>(
  tools: ThreadTools,
  input: Readonly<Record<string, unknown>>,
  schema: S,
) => tools.call("t3_swarm", input, schema);

const AGENT_NAMES = [
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_SESSION_ID",
  "CODEX_THREAD_ID",
  "FOXDB_AGENT",
  "FOXDB_HARNESS",
  "FOXDB_SESSION",
  "OPENCODE_SESSION_ID",
];
/** Fox's own terminals carry their chat's id too, but there the person types. */
const typedByPerson = (env: NodeJS.ProcessEnv) =>
  !AGENT_NAMES.some((name) => env[name]) && (!env[AGENT_THREAD_ENV] || Boolean(env[TERMINAL_ENV]));

const startCommand = Command.make("start", {
  ...common,
  tasks: Argument.String("task").pipe(
    Argument.withDescription("What one worker does. Repeat it for more workers."),
    Argument.atLeast(1),
  ),
  thread: Flag.String("thread").pipe(
    Flag.withDescription("The chat that leads the group and gets the results."),
  ),
  provider: Flag.String("provider").pipe(
    Flag.withDescription(
      "Agent program: claudeAgent, codex, opencode. Several, separated by commas, take turns.",
    ),
    Flag.optional,
  ),
  machine: Flag.String("machine").pipe(
    Flag.withDescription(
      'Paired machine name or id, or "any". A comma-separated list takes turns.',
    ),
    Flag.optional,
  ),
  shared: Flag.Boolean("shared").pipe(
    Flag.withDescription("Work in the chat's own folder. Only for tasks that change no files."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Start a group of agents that work at the same time."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const providers = Option.match(flags.provider, {
        onNone: () => [],
        onSome: (list) => list.split(",").flatMap((name) => (name.trim() ? [name.trim()] : [])),
      });
      if (Option.isSome(flags.provider) && providers.length === 0) {
        return yield* new ThreadUsageError({ detail: "--provider cannot be blank." });
      }
      const machines = Option.match(flags.machine, {
        onNone: () => [],
        onSome: (list) =>
          list
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean),
      });
      if (Option.isSome(flags.machine) && machines.length === 0) {
        return yield* new ThreadUsageError({ detail: "--machine cannot be blank." });
      }
      const tasks = flags.tasks.map((task, index): SwarmTask => {
        const provider = providers[index % Math.max(1, providers.length)];
        const machine = machines[index % Math.max(1, machines.length)];
        return {
          task,
          ...(provider === undefined ? {} : { provider }),
          ...(machine === undefined ? {} : { machine }),
          ...(flags.shared ? { shared: true } : {}),
        };
      });
      yield* withThreadTools(
        { ...flags, startedByUser: typedByPerson(yield* HostProcess.Environment) },
        Effect.fn("cli.swarm.start")(function* (tools) {
          const input = { action: "start", threadId: ThreadId.make(flags.thread), tasks };
          yield* printResult(yield* call(tools, input, GroupResult), flags.json);
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const listCommand = Command.make("list", {
  ...common,
  thread: Flag.String("thread").pipe(
    Flag.withDescription("Only the groups of this chat."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("List agent groups and how many agents run."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.swarm.list")(function* (tools) {
        const result = yield* call(
          tools,
          {
            action: "list",
            ...(Option.isSome(flags.thread) ? { threadId: flags.thread.value } : {}),
          },
          GroupResult,
        );
        yield* printResult(result, flags.json);
        if (!flags.json) {
          yield* Console.log(`${result.running ?? 0} of ${result.limit ?? 0} workers run now.`);
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const waitCommand = Command.make("wait", {
  ...common,
  group: groupArgument,
  any: Flag.Boolean("any").pipe(
    Flag.withDescription("Return when one worker ended or needs an answer. Default: all."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Wait until the workers of a group ended or need an answer."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.swarm.wait")(function* (tools) {
        const input = {
          action: "wait",
          group: flags.group,
          until: flags.any ? "any" : "all",
        };
        const Waited = Schema.Struct({
          ...GroupResult.fields,
          timedOut: Schema.optional(Schema.Boolean),
        });
        let result = yield* call(tools, input, Waited);
        while (result.timedOut === true) result = yield* call(tools, input, Waited);
        yield* printResult(result, flags.json);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const sendCommand = Command.make("send", {
  ...common,
  id: Argument.String("id").pipe(Argument.withDescription("Worker or group id.")),
  message: Argument.String("message").pipe(Argument.withDescription("The follow-up.")),
}).pipe(
  Command.withDescription("Send a follow-up to a worker or group."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.swarm.send")(function* (tools) {
        const isGroup = flags.id.startsWith("swarm-");
        const target = isGroup ? { group: flags.id } : { worker: flags.id };
        const result = yield* call(
          tools,
          { action: "send", ...target, message: flags.message },
          Schema.Struct({
            ...WorkersResult.fields,
            failures: Schema.optional(Schema.Array(SwarmSendFailure)),
          }),
        );
        if (flags.json) yield* printJson(result);
        else yield* Console.log(isGroup ? `Sent to ${result.workers.length} workers.` : "Sent.");
        if (result.failures?.length) {
          return yield* new ThreadUsageError({
            detail: result.failures
              .map(({ workerId, reason }) => `${workerId}: ${reason}`)
              .join("\n"),
          });
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const readCommand = Command.make("read", { ...common, worker: workerArgument }).pipe(
  Command.withDescription("Print a worker's result, or its last line while it works."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.swarm.read")(function* (tools) {
        const result = yield* call(tools, { action: "read", worker: flags.worker }, WorkersResult);
        if (flags.json) return yield* printJson(result);
        for (const worker of result.workers) {
          yield* Console.log(worker.result ?? worker.reason ?? worker.lastLine ?? worker.state);
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const stopCommand = Command.make("stop", {
  ...common,
  id: Argument.String("id").pipe(
    Argument.withDescription("A group id stops every worker in it. A worker id stops that one."),
  ),
}).pipe(
  Command.withDescription("Stop a group or one worker."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.swarm.stop")(function* (tools) {
        const target = flags.id.startsWith("worker-") ? { worker: flags.id } : { group: flags.id };
        yield* printResult(
          yield* call(tools, { action: "stop", ...target }, GroupResult),
          flags.json,
        );
      }),
    ).pipe(reportThreadErrors),
  ),
);

export const swarmCommand = Command.make("swarm").pipe(
  Command.withDescription("Start, follow and stop groups of agents on the running server."),
  Command.withSubcommands([
    startCommand,
    listCommand,
    waitCommand,
    sendCommand,
    readCommand,
    stopCommand,
  ]),
);
