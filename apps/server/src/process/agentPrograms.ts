// oxlint-disable-next-line effecttsgo/node-builtin-import -- a signal must follow the check of the start time at once
import * as NodeFS from "node:fs";

import type { AgentProgram, AgentProgramRef } from "@t3tools/contracts/agentPrograms";
import { type AgentProcess, AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { AGENT_MCP_SERVER_ENV, AGENT_THREAD_ENV } from "../preview/PortScanner.ts";
import * as ProcessRunner from "../processRunner.ts";
import { TERMINAL_ENV } from "../superAgent/AgentPrograms.ts";
import { SCOPE_KEEPER_ENV } from "./agentScope.ts";
import * as MacProcessEnvironment from "./macProcessEnvironment.ts";
import * as MacProcessStart from "./macProcessStart.ts";

/** A program tied to the session of one chat. */
export interface SessionProgram extends Omit<AgentProgram, "chat"> {
  readonly threadId: string;
}

export interface ProcessRow {
  readonly pid: number;
  readonly parent: number;
  readonly startedAt: string;
  /** Milliseconds since 1970. */
  readonly since: number;
  readonly argv: ReadonlyArray<string>;
  /** The file it runs, where the system tells. */
  readonly executable: string | undefined;
  /** What it was launched with; undefined where the system hides it. A program can make it up. */
  readonly marks:
    | {
        readonly threadId: string | undefined;
        readonly terminal: boolean;
        /** An agent started it as a command, not as one of its own helpers. */
        readonly command: boolean;
        /** An MCP server that Fox configured, or what one started. */
        readonly mcpServer: boolean;
      }
    | undefined;
}

export interface ProcessGroup {
  /** Whose session the whole group is; undefined where only marks tell. */
  readonly threadId: string | undefined;
  readonly rows: ReadonlyArray<ProcessRow>;
  /** The name of the agent when the row is an agent itself, not what one started. */
  readonly agentOf: (row: ProcessRow) => string | undefined;
  /** Fox keeps this sleeper in a scope of its own; see `HOLD_SCRIPT` in `agentScope.ts`. */
  readonly keeper?: string | undefined;
}

/** Names one process for good. */
export const keyOf = ({ pid, startedAt }: AgentProgramRef) => `${pid}:${startedAt}`;

const MAX_NAME = 48;
const MAX_COMMAND = 400;

const cut = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

const readable = (words: ReadonlyArray<string>) =>
  words
    .join(" ")
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();

/** A command line as a person would say it: no folders, no control characters, not long. */
export const programName = (argv: ReadonlyArray<string>) =>
  cut(
    readable(
      argv
        .slice(0, 4)
        .map((word) => (/^\/\S+$/.test(word) ? word.slice(word.lastIndexOf("/") + 1) : word)),
    ),
    MAX_NAME,
  );

/**
 * The first command that needs one of these starts it, and then everyone on the computer uses it,
 * so an agent that did so does not own it.
 */
const SHARED_DAEMONS = new Set([
  "adb",
  "containerd",
  "containerd-shim-runc-v2",
  "dbus-broker",
  "dbus-daemon",
  "dirmngr",
  "dockerd",
  "gnome-keyring-daemon",
  "gpg-agent",
  "keyboxd",
  "scdaemon",
  "screen",
  "ssh-agent",
  "tmux",
  "watchman",
]);

const fileName = (path: string) =>
  path.replace(/ \(deleted\)$/, "").slice(path.lastIndexOf("/") + 1);

/** These start one command in a sandbox and wait for it. */
const SANDBOX_LAUNCHERS = new Set(["bwrap", "codex-linux-sandbox"]);
const isLauncher = ({ argv }: ProcessRow) => SANDBOX_LAUNCHERS.has(fileName(argv[0] ?? ""));

/** These mark every command they run, so a program without that mark is one of their helpers. */
const MARKS_COMMANDS = /claude|codex|cursor/i;

/** What the agents of a group left running, for the chats that are known for certain. */
export const selectPrograms = ({
  threadId,
  rows,
  agentOf,
  keeper,
}: ProcessGroup): ReadonlyArray<SessionProgram> => {
  const table = new Map(rows.map((row) => [row.pid, row]));
  const children = Map.groupBy(rows, ({ parent }) => parent);
  // Apple's own shells hide their environment; what they started tells whose they are.
  const startedHelper = (row: ProcessRow): boolean =>
    (children.get(row.pid) ?? []).some((child) =>
      child.marks === undefined
        ? startedHelper(child)
        : child.marks.threadId !== undefined && !child.marks.command,
    );
  const found = rows.flatMap((row) => {
    const chain: Array<ProcessRow> = [];
    let above: ProcessRow | undefined = row;
    while (above && agentOf(above) === undefined && !chain.includes(above)) {
      chain.push(above);
      above = table.get(above.parent);
    }
    const agent = above && agentOf(above);
    if (chain.length === 0 || keyOf(row) === keeper) return [];
    if (row.executable !== undefined && SHARED_DAEMONS.has(fileName(row.executable))) return [];
    // The topmost mark is the one an agent set; a program further down can write another one.
    const marked = [...chain, ...(above ? [above] : [])].findLast(
      ({ marks }) => marks?.threadId !== undefined || marks?.terminal,
    )?.marks;
    const owner = threadId ?? (marked?.terminal ? undefined : marked?.threadId);
    if (owner === undefined) return [];
    const isHelper =
      agent !== undefined &&
      !chain.some(({ marks }) => marks?.command) &&
      (chain.some(({ marks }) => marks?.mcpServer) ||
        (MARKS_COMMANDS.test(agent) &&
          chain.every((step) =>
            step.marks === undefined ? startedHelper(step) : step.marks.threadId !== undefined,
          )));
    return isHelper ? [] : [{ row, owner }];
  });
  const listed = new Set(found.map(({ row }) => row));
  /** The first command a launcher runs, through launchers of its own. */
  const commandOf = (launcher: ProcessRow): ProcessRow | undefined => {
    for (const child of children.get(launcher.pid) ?? []) {
      const command = isLauncher(child) ? commandOf(child) : child;
      if (command !== undefined && listed.has(command)) return command;
    }
    return undefined;
  };
  const launchers = Map.groupBy(
    found.map(({ row }) => row).filter((row) => isLauncher(row) && commandOf(row) !== undefined),
    commandOf,
  );
  const folded = new Set([...launchers.values()].flat());
  return found.flatMap(({ row, owner }) => {
    if (folded.has(row)) return [];
    const own = launchers.get(row);
    return [
      {
        pid: row.pid,
        startedAt: row.startedAt,
        name: programName(row.argv),
        command: cut(readable(row.argv), MAX_COMMAND),
        since: DateTime.formatIso(DateTime.makeUnsafe(row.since)),
        threadId: owner,
        ...(own && { launchers: own.map(({ pid, startedAt }) => ({ pid, startedAt })) }),
      },
    ];
  });
};

/** Set by the agents on the commands they run, and not on their own helpers. */
const COMMAND_MARKS = ["CODEX_TOOL_CALL_ID", "CLAUDECODE", "GEMINI_CLI", "CURSOR_AGENT"];

const valueIn = (entries: ReadonlyArray<string>, name: string) =>
  entries.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);

const readMarks = (entries: ReadonlyArray<string>, own: NodeJS.ProcessEnv) => {
  // Fox can run in a terminal of an agent itself; what it inherited marks nothing.
  const valueOf = (name: string) => {
    const value = valueIn(entries, name);
    return value === "" || value === own[name] ? undefined : value;
  };
  return {
    threadId: valueOf(AGENT_THREAD_ENV),
    terminal: valueOf(TERMINAL_ENV) !== undefined,
    mcpServer: valueOf(AGENT_MCP_SERVER_ENV) !== undefined,
    command: COMMAND_MARKS.some((name) => valueOf(name) !== undefined),
  };
};

const makeList = <A, E, R>(list: Effect.Effect<A, E, R>) =>
  list.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not list the programs of agents", { cause }).pipe(
        Effect.as(undefined),
      ),
    ),
    Effect.withSpan("agentPrograms.list"),
  );

const signalWhen = (isSame: (ref: AgentProgramRef) => boolean) =>
  Effect.fnUntraced(function* (ref: AgentProgramRef, name: "SIGTERM" | "SIGKILL") {
    yield* Effect.sync(() => {
      try {
        if (isSame(ref)) process.kill(ref.pid, name);
      } catch {
        // It ended meanwhile, or belongs to another user.
      }
    });
  });

export interface AgentProgramsReader {
  /** What agents of Fox left running and Fox can tie to a chat; undefined when it cannot look. */
  readonly list: Effect.Effect<ReadonlyArray<SessionProgram> | undefined>;
  /** Signals the process only while it is still the one with this start time. */
  readonly signal: (ref: AgentProgramRef, name: "SIGTERM" | "SIGKILL") => Effect.Effect<void>;
}

class ProcessTableError extends Schema.TaggedError<ProcessTableError>()("ProcessTableError", {
  message: Schema.String,
}) {}

/** Every Linux kernel reports process times in this unit, whatever its own clock rate is. */
const TICKS_PER_SECOND = 100;

/** The fields of `/proc/<pid>/stat` after the name, which can hold spaces and brackets itself. */
const parseStat = (text: string) => {
  const end = text.lastIndexOf(")");
  const fields = text.slice(end + 2).split(" ");
  return {
    name: text.slice(text.indexOf("(") + 1, end),
    ended: fields[0] === "Z" || fields[0] === "X",
    parent: Number(fields[1]),
    startedAt: fields[19]!,
  };
};

/** The sleeper of an agent that ended before the first look: it started before all others. */
const firstSleeper = (rows: ReadonlyArray<ProcessRow>) => {
  const first = rows.toSorted((a, b) => a.since - b.since || a.pid - b.pid)[0];
  return fileName(first?.executable ?? "") === "sleep" ? first : undefined;
};

/** Fails when Linux cannot be read, but not for a process that ended meanwhile. */
const makeLinux = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const own = yield* HostProcess.Environment;
  const { agentProcesses } = yield* AgentScope;
  const keepers = new Map<string, string>();
  const readFile = (pid: number, name: string) => fileSystem.readFileString(`/proc/${pid}/${name}`);
  const hidden = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.orElseSucceed(() => undefined));

  const readStat = Effect.fnUntraced(function* (pid: number) {
    const stat = yield* readFile(pid, "stat").pipe(
      Effect.map(parseStat),
      Effect.catch((cause) =>
        // A process that ended has no folder; any other failure must not hide a program.
        fileSystem
          .exists(`/proc/${pid}`)
          .pipe(Effect.flatMap((exists) => (exists ? Effect.fail(cause) : Effect.undefined))),
      ),
    );
    return stat?.ended ? undefined : stat;
  });

  const list = Effect.gen(function* () {
    const listed = yield* agentProcesses;
    if (listed === undefined) {
      return yield* new ProcessTableError({ message: "The agents' scopes cannot be read." });
    }
    const booted = /^btime (\d+)$/m.exec(yield* fileSystem.readFileString("/proc/stat"))?.[1];
    const bootedAt = Number(booted) * 1000;
    const readRows = (pids: ReadonlyArray<number>) =>
      Effect.forEach(
        pids,
        Effect.fnUntraced(function* (pid) {
          const stat = yield* readStat(pid);
          if (stat === undefined) return [];
          const command = yield* hidden(readFile(pid, "cmdline"));
          const argv = (command ?? "").split("\0").filter(Boolean);
          const environ = (yield* hidden(readFile(pid, "environ")))?.split("\0");
          return [
            {
              pid,
              parent: stat.parent,
              startedAt: stat.startedAt,
              since: bootedAt + (Number(stat.startedAt) / TICKS_PER_SECOND) * 1000,
              argv: argv.length === 0 ? [stat.name] : argv,
              executable: yield* hidden(fileSystem.readLink(`/proc/${pid}/exe`)),
              marks: environ && readMarks(environ, own),
              keeper: Number(environ && valueIn(environ, SCOPE_KEEPER_ENV)),
            } satisfies ProcessRow & { readonly keeper: number },
          ];
        }),
        { concurrency: 16 },
      ).pipe(Effect.map((rows) => rows.flat()));
    if (listed === "unscoped") {
      const pids = (yield* fileSystem.readDirectory("/proc"))
        .filter((name) => /^\d+$/.test(name))
        .map(Number);
      const rows = yield* readRows(pids);
      return selectPrograms({
        threadId: undefined,
        rows,
        agentOf: ({ parent, argv, marks }) =>
          parent === process.pid && !marks?.command ? programName(argv.slice(0, 2)) : undefined,
      });
    }
    /** An agent is started by Fox, directly or through its launcher; what outlives it is not. */
    const startedByFox = Effect.fnUntraced(function* (pid: number) {
      for (let next = pid; next > 1;) {
        if (next === process.pid) return true;
        const stat = yield* readStat(next);
        if (stat === undefined) return false;
        next = stat.parent;
      }
      return false;
    });
    const found = yield* Effect.forEach(listed, ({ agent, threadId, unit, pids }) =>
      Effect.gen(function* () {
        const rows = yield* readRows(pids);
        const inside = new Set(rows.map(({ pid }) => pid));
        const tops = rows.filter(({ parent }) => !inside.has(parent));
        const agents = new Set(yield* Effect.filter(tops, ({ parent }) => startedByFox(parent)));
        const agentPids = new Set([...agents].map(({ pid }) => pid));
        // Kept for when the agent has ended and its sleeper still waits.
        const keeper =
          rows.find(({ pid }) => [...agents].some((row) => row.keeper === pid)) ??
          (agents.size > 0 || keepers.has(unit) ? undefined : firstSleeper(rows));
        if (keeper !== undefined) keepers.set(unit, keyOf(keeper));
        return selectPrograms({
          threadId,
          rows,
          keeper: keepers.get(unit),
          agentOf: ({ pid }) => (agentPids.has(pid) ? agent : undefined),
        });
      }),
    );
    return found.flat();
  });
  const isSame = ({ pid, startedAt }: AgentProgramRef) =>
    parseStat(NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8")).startedAt === startedAt;
  return { list: makeList(list), signal: signalWhen(isSame) } satisfies AgentProgramsReader;
});

const makeMac = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const own = yield* HostProcess.Environment;
  const { processes } = yield* AgentScope;
  const readStart = yield* MacProcessStart.makeMacProcessStart;
  if (readStart === null) {
    return {
      list: makeList(new ProcessTableError({ message: "The system library is missing." })),
      signal: () => Effect.void,
    } satisfies AgentProgramsReader;
  }

  const list = Effect.gen(function* () {
    const { stdout } = yield* runner.run({
      command: "/bin/ps",
      args: ["-x", "-ww", "-o", "pid=,command="],
      env: { LC_ALL: "C" },
      timeout: "5 seconds",
    });
    const listed = stdout.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      return match === null ? [] : [{ pid: Number(match[1]), command: match[2]! }];
    });
    const pids = listed.map(({ pid }) => pid);
    const environments = yield* MacProcessEnvironment.readMacProcessEnvironments(pids);
    const launches = yield* MacProcessEnvironment.readMacProcessLaunches(pids, AGENT_THREAD_ENV);
    const rows = listed.flatMap(({ pid, command }): Array<ProcessRow> => {
      const start = readStart(pid);
      if (start === undefined) return [];
      const entries = environments.get(pid);
      return [
        {
          pid,
          parent: start.parent,
          startedAt: start.startedAt,
          since: Number(BigInt(start.startedAt) / 1000n),
          argv: command.split(" "),
          executable: launches.get(pid)?.executable,
          marks: entries === undefined ? undefined : readMarks(entries, own),
        },
      ];
    });
    const agents = processes?.roots ?? new Map<number, AgentProcess>();
    return selectPrograms({
      threadId: undefined,
      rows: rows.map((row) => {
        const threadId = agents.get(row.pid)?.threadId;
        return threadId === undefined
          ? row
          : {
              ...row,
              marks: { terminal: false, command: false, mcpServer: false, ...row.marks, threadId },
            };
      }),
      agentOf: ({ pid, parent, argv }) =>
        agents.get(pid)?.agent ??
        (parent === process.pid ? programName(argv.slice(0, 2)) : undefined),
    });
  });
  const isSame = ({ pid, startedAt }: AgentProgramRef) => readStart(pid)?.startedAt === startedAt;
  return { list: makeList(list), signal: signalWhen(isSame) } satisfies AgentProgramsReader;
});

export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform === "linux") return yield* makeLinux;
  if (platform === "darwin") return yield* makeMac;
  // Windows holds agents in jobs, and its sandbox runs them as another user.
  return { list: Effect.succeed([]), signal: () => Effect.void } satisfies AgentProgramsReader;
});
