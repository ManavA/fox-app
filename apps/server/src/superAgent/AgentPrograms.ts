import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { AGENT_THREAD_ENV } from "../preview/PortScanner.ts";
import * as MacProcessEnvironment from "../process/macProcessEnvironment.ts";
import * as ProcessLauncher from "../process/ProcessLauncher.ts";
import * as ProcessRunner from "../processRunner.ts";

/** Set next to the thread in the terminals of a thread, which the person shares with its agent. */
export const TERMINAL_ENV = "FOX_TERMINAL_ID";
const CHECK_EVERY = "250 millis";
/** Rounds between SIGTERM and SIGKILL, and until a program that cannot be ended is left alone. */
const GRACE_ROUNDS = 12;
const LAST_ROUND = GRACE_ROUNDS + 8;

export interface ProgramRow {
  readonly pid: number;
  readonly parent: number;
  /** Who adopts programs whose parent ended: init, or the user's systemd. */
  readonly adopts: boolean;
  /** macOS hides the environment of its own command line tools, also when an agent starts them. */
  readonly systemTool: boolean;
  /** Undefined when it cannot be read. */
  readonly environment:
    | { readonly threadId: ThreadId | null; readonly terminal: boolean }
    | undefined;
}

/**
 * The programs that the agent of a thread started and that no longer hang below its CLI. The
 * thread in a program's launch environment, which it inherits, names the agent. Anything between
 * such a program and init that is not the agent's leaves it alone: this server, another one, or a
 * terminal multiplexer of the person's.
 */
export const detachedPrograms = (
  rows: ReadonlyArray<ProgramRow>,
  server: ReadonlyArray<number>,
): ReadonlyMap<number, ThreadId> => {
  const table = new Map(rows.map((row) => [row.pid, row]));
  // As init, this server adopts orphans itself, so they look like its own agents.
  if (server.some((pid) => table.get(pid)?.adopts !== false)) return new Map();
  /** `pid` and what is above it, nearest first, or null when the table has a hole. */
  const chainOf = (pid: number) => {
    const chain: Array<ProgramRow> = [];
    for (let row = table.get(pid); ; row = table.get(row.parent)) {
      if (row === undefined || chain.includes(row)) return null;
      if (row.adopts) return chain;
      chain.push(row);
    }
  };
  const own = new Set(server.flatMap((pid) => chainOf(pid)?.map((row) => row.pid) ?? [pid]));
  const found = new Map<number, ThreadId>();
  for (const { pid } of rows) {
    const chain = chainOf(pid);
    if (chain === null || chain.some((row) => own.has(row.pid) || row.environment?.terminal)) {
      continue;
    }
    // From the top: the agent's outermost program decides, also for what that one started.
    const top = chain.findLastIndex((row) => row.environment?.threadId != null);
    const threadId = chain[top]?.environment?.threadId;
    if (threadId == null) continue;
    const above = chain.slice(top + 1);
    if (above.every((row) => row.environment === undefined && row.systemTool)) {
      for (const row of [chain[0]!, ...above]) found.set(row.pid, threadId);
    }
  }
  return found;
};

export interface AgentProgramsShape {
  /** Ends what agents detached from themselves, for each thread that `of` accepts. */
  readonly endDetached: (of: (threadId: ThreadId) => Effect.Effect<boolean>) => Effect.Effect<void>;
}

/** Does nothing where nothing provides it, and on Windows. */
export const AgentPrograms = Context.Reference<AgentProgramsShape>("t3/superAgent/AgentPrograms", {
  defaultValue: () => ({ endDetached: () => Effect.void }),
});

const parseEnvironment = (entries: ReadonlyArray<string>) => {
  const value = (name: string) =>
    entries.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
  const threadId = value(AGENT_THREAD_ENV);
  return {
    threadId: threadId ? ThreadId.make(threadId) : null,
    terminal: Boolean(value(TERMINAL_ENV)),
  };
};

export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const fileSystem = yield* FileSystem.FileSystem;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const launcher = yield* ProcessLauncher.ProcessLauncher;
  if (platform !== "linux" && platform !== "darwin") return { endDetached: () => Effect.void };

  const readLinuxRow = Effect.fnUntraced(function* (pid: number) {
    const stat = yield* fileSystem.readFileString(`/proc/${pid}/stat`);
    const end = stat.lastIndexOf(")");
    const name = stat.slice(stat.indexOf("(") + 1, end);
    const [state, parent] = stat.slice(end + 2).split(" ");
    if (state === "Z") return [];
    // A kernel thread and a program that emptied its environment read as empty.
    const environ = yield* fileSystem
      .readFileString(`/proc/${pid}/environ`)
      .pipe(Effect.orElseSucceed(() => undefined));
    return [
      {
        pid,
        parent: Number(parent),
        adopts: pid === 1 || (name === "systemd" && parent === "1"),
        systemTool: false,
        environment: environ === undefined ? undefined : parseEnvironment(environ.split("\0")),
      } satisfies ProgramRow,
    ];
  });

  const readLinux = fileSystem.readDirectory("/proc").pipe(
    Effect.map((names) => names.filter((name) => /^\d+$/.test(name)).map(Number)),
    Effect.flatMap(
      Effect.forEach((pid) => readLinuxRow(pid).pipe(Effect.orElseSucceed(() => [])), {
        concurrency: 16,
      }),
    ),
    Effect.map((rows) => rows.flat()),
  );

  const readMac = Effect.gen(function* () {
    const { stdout } = yield* processRunner.run({
      command: "/bin/ps",
      args: ["-A", "-ww", "-o", "pid=,ppid=,uid=,comm="],
      timeout: "5 seconds",
    });
    const listed = stdout.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      return match === null
        ? []
        : [{ pid: +match[1]!, parent: +match[2]!, uid: +match[3]!, program: match[4]! }];
    });
    const environments = yield* MacProcessEnvironment.readMacProcessEnvironments(
      listed.filter(({ uid }) => uid === process.getuid?.()).map(({ pid }) => pid),
    );
    return listed.map(({ pid, parent, uid, program }): ProgramRow => {
      const entries = environments.get(pid);
      return {
        pid,
        parent,
        adopts: pid === 1,
        // A login shell is listed as `-zsh`, and belongs to a terminal of the person's.
        systemTool: uid === process.getuid?.() && /^\/(?:usr\/)?s?bin\//.test(program),
        environment: entries === undefined ? undefined : parseEnvironment(entries),
      };
    });
  });

  const read = Effect.gen(function* () {
    const rows = yield* platform === "linux" ? readLinux : readMac;
    const launcherPid = yield* launcher.currentPid;
    return detachedPrograms(rows, [
      process.pid,
      ...(launcherPid === undefined ? [] : [launcherPid]),
    ]);
  });

  const signal = (pid: number, name: "SIGTERM" | "SIGKILL") =>
    Effect.sync(() => {
      try {
        process.kill(pid, name);
      } catch {
        // It ended meanwhile, or belongs to another user.
      }
    });

  const endDetached: AgentProgramsShape["endDetached"] = Effect.fn("AgentPrograms.endDetached")(
    function* (of) {
      const targets = new Map<number, ThreadId>();
      for (const [threadId, programs] of Map.groupBy(yield* read, ([, thread]) => thread)) {
        if (yield* of(threadId)) for (const [pid] of programs) targets.set(pid, threadId);
      }
      // Only these: what the agent starts after the person's next message has to stay.
      for (let round = 0; targets.size > 0 && round <= LAST_ROUND; round++) {
        if (round > 0) {
          yield* Effect.sleep(CHECK_EVERY);
          // Read again before each signal, so that a reused pid is never hit.
          const now = yield* read;
          for (const [pid, threadId] of targets) {
            if (now.get(pid) !== threadId) targets.delete(pid);
          }
        }
        if (round !== 0 && round < GRACE_ROUNDS) continue;
        yield* Effect.forEach(
          targets.keys(),
          (pid) => signal(pid, round === 0 ? "SIGTERM" : "SIGKILL"),
          { discard: true },
        );
      }
      if (targets.size > 0) {
        yield* Effect.logWarning("Some programs that an agent started did not end", {
          pids: [...targets.keys()],
        });
      }
    },
    Effect.catch((error) => Effect.logWarning("Could not end an agent's programs", error)),
  );
  return { endDetached } satisfies AgentProgramsShape;
});

export const layer = Layer.effect(AgentPrograms, make);
