import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { AGENT_THREAD_ENV } from "../preview/PortScanner.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { TERMINAL_ENV } from "../superAgent/AgentPrograms.ts";
import * as MacProcessEnvironment from "./macProcessEnvironment.ts";
import * as MacSandbox from "./macSandbox.ts";

export interface FolderProgram {
  readonly pid: number;
  /** With the pid, names one process for good. */
  readonly startedAt: string;
  readonly name: string;
  /** Started by an agent of Fox. Otherwise only the person can say whether it may be stopped. */
  readonly certain: boolean;
  /** Runs another program of this list, which says more about it. */
  readonly hasChild: boolean;
}

interface Mount {
  readonly device: string;
  readonly root: string;
  readonly at: string;
  readonly writable: boolean;
}

/** Parses `/proc/<pid>/mountinfo`. */
export const parseMounts = (text: string): ReadonlyArray<Mount> =>
  text.split("\n").flatMap((line) => {
    const [, , device, root, at, options] = line
      .split(" ")
      .map((field) =>
        field.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))),
      );
    return options === undefined
      ? []
      : [{ device: device!, root: root!, at: at!, writable: options.split(",").includes("rw") }];
  });

const contains = (parent: string, child: string) =>
  parent === child || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);

/** Where a folder is on its disk, which stays the same under every name it is mounted as. */
export const folderIdentity = (mounts: ReadonlyArray<Mount>, folder: string) => {
  const mount = mounts
    .filter(({ at }) => contains(at, folder))
    .reduce<Mount | undefined>(
      (best, next) => (best === undefined || next.at.length >= best.at.length ? next : best),
      undefined,
    );
  if (mount === undefined) return undefined;
  const inside = folder.slice(mount.at === "/" ? 0 : mount.at.length);
  return { device: mount.device, path: `${mount.root === "/" ? "" : mount.root}${inside}` || "/" };
};

export const canWriteFolder = (
  mounts: ReadonlyArray<Mount>,
  folder: { readonly device: string; readonly path: string },
) =>
  mounts.some(
    ({ device, root, writable }) =>
      writable &&
      device === folder.device &&
      (contains(root, folder.path) || contains(folder.path, root)),
  );

export interface ProgramRow {
  readonly pid: number;
  readonly parent: number;
  readonly startedAt: string;
  readonly name: string;
  /** The kernel limits it, so an agent without full access may have started it. */
  readonly confined: boolean;
  /** Only holds a sandbox open; what runs in the sandbox is judged instead. */
  readonly launcher: boolean;
  readonly canWrite: boolean;
  /** A command that a coding agent started, not confined, working in the folder. */
  readonly commandInFolder: boolean;
  /** Not confined and working in the folder, but macOS hides the environment of its own tools. */
  readonly hiddenInFolder?: boolean;
  /** What it was launched with. A program can leave this out or make it up. */
  readonly environment: { readonly agent: boolean; readonly terminal: boolean } | undefined;
}

/**
 * The programs to stop before the folder's files are written. `scoped` holds the processes in
 * Fox's own agent scopes, which none can leave; without scopes, marks in the environment only
 * tell which programs are certainly an agent's.
 */
export const selectPrograms = (
  rows: ReadonlyArray<ProgramRow>,
  server: number,
  scoped: ReadonlySet<number> | null,
): ReadonlyArray<FolderProgram> => {
  const table = new Map(rows.map((row) => [row.pid, row]));
  const chainOf = (pid: number) => {
    const chain: Array<ProgramRow> = [];
    for (let row = table.get(pid); row && !chain.includes(row); row = table.get(row.parent)) {
      chain.push(row);
    }
    return chain;
  };
  const aboveServer = new Set(
    chainOf(server)
      .slice(1)
      .map(({ pid }) => pid)
      .filter((pid) => pid !== 1),
  );
  // An agent also starts its helpers from a shell; those show an environment without a mark.
  const isHiddenCommand = ({ pid }: ProgramRow) =>
    chainOf(pid)
      .slice(1)
      .some(({ environment }) => environment?.agent && !environment.terminal) &&
    !rows.some((row) => row.parent === pid && row.environment && !row.commandInFolder);
  const found = new Map<number, boolean>();
  for (const row of rows) {
    if (row.pid === server || aboveServer.has(row.pid) || aboveServer.has(row.parent)) continue;
    const reaches = row.confined
      ? row.canWrite
      : row.commandInFolder || (row.hiddenInFolder && isHiddenCommand(row));
    if (!reaches) continue;
    if (scoped !== null) {
      if (scoped.has(row.pid)) found.set(row.pid, true);
      continue;
    }
    const chain = chainOf(row.pid);
    if (chain.some((above) => !above.confined && above.environment?.terminal)) continue;
    const certain = chain.some(({ environment }) => environment?.agent && !environment.terminal);
    if (certain || row.confined) found.set(row.pid, certain);
  }
  for (const [pid, certain] of Array.from(found)) {
    const above = table.get(table.get(pid)!.parent);
    if (above?.launcher && (scoped === null || scoped.has(above.pid))) {
      found.set(above.pid, certain);
    }
  }
  const parents = new Set([...found.keys()].map((pid) => table.get(pid)!.parent));
  return [...found]
    .sort(([a], [b]) => a - b)
    .map(([pid, certain]) => {
      const { startedAt, name } = table.get(pid)!;
      return { pid, startedAt, name, certain, hasChild: parents.has(pid) };
    });
};

const MAX_NAME = 48;

/** A command line as a person would say it: no folders, no control characters, not long. */
export const programName = (argv: ReadonlyArray<string>, fallback: string) => {
  const words = argv
    .slice(0, 4)
    .map((word) => (/^\/\S+$/.test(word) ? word.slice(word.lastIndexOf("/") + 1) : word))
    .join(" ")
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();
  const name = words === "" ? fallback : words;
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name;
};

/** Set by the agents on the commands they run, and not on their own helpers. */
const COMMAND_MARKS = ["CODEX_TOOL_CALL_ID", "CLAUDECODE", "GEMINI_CLI", "CURSOR_AGENT"];

const readMarks = (entries: ReadonlyArray<string>, own: NodeJS.ProcessEnv) => {
  const has = (name: string) =>
    !own[name] && entries.some((entry) => entry.startsWith(`${name}=`) && entry !== `${name}=`);
  return {
    environment: { agent: has(AGENT_THREAD_ENV), terminal: has(TERMINAL_ENV) },
    command: COMMAND_MARKS.some(has),
  };
};

const makeLinux = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const own = yield* HostProcess.Environment;
  const { agentProcesses } = yield* AgentScope;
  const optional = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.orElseSucceed(() => undefined));
  const readFile = (pid: number | "self", name: string) =>
    fileSystem.readFileString(`/proc/${pid}/${name}`);
  const readLink = (pid: number | "self", name: string) =>
    optional(fileSystem.readLink(`/proc/${pid}/${name}`));

  return Effect.fn("folderPrograms.linux")(function* (folders: ReadonlyArray<string>) {
    const listed = yield* agentProcesses;
    if (listed === undefined) return undefined;
    const scoped = listed === "unscoped" ? null : new Set(listed);
    if (scoped?.size === 0) return [];
    const [mounts, namespace, status] = yield* Effect.all([
      readFile("self", "mountinfo").pipe(Effect.map(parseMounts)),
      readLink("self", "ns/mnt"),
      readFile("self", "status"),
    ]);
    const isLimited = (text: string) => /^NoNewPrivs:\s*1$/m.test(text);
    const selfLimited = isLimited(status);
    const targets = folders.map((folder) => folderIdentity(mounts, folder));

    const readRow = Effect.fnUntraced(function* (pid: number) {
      const stat = yield* readFile(pid, "stat");
      const end = stat.lastIndexOf(")");
      const fields = stat.slice(end + 2).split(" ");
      if (fields[0] === "Z" || fields[0] === "X") return [];
      const [ownStatus, itsNamespace, exe, cwd, command] = yield* Effect.all([
        optional(readFile(pid, "status")),
        readLink(pid, "ns/mnt"),
        readLink(pid, "exe"),
        readLink(pid, "cwd"),
        optional(readFile(pid, "cmdline")),
      ]);
      const launcher = itsNamespace === namespace && exe?.endsWith("/bwrap") === true;
      const limited = ownStatus === undefined || isLimited(ownStatus);
      const confined =
        itsNamespace === undefined
          ? limited
          : itsNamespace !== namespace || (limited && !selfLimited && !launcher);
      const itsMounts = confined ? yield* optional(readFile(pid, "mountinfo")) : undefined;
      const parsed = itsMounts === undefined ? undefined : parseMounts(itsMounts);
      const environ = yield* optional(readFile(pid, "environ"));
      const marks = environ === undefined ? undefined : readMarks(environ.split("\0"), own);
      return [
        {
          pid,
          parent: Number(fields[1]),
          startedAt: fields[19]!,
          name: programName(
            (command ?? "").split("\0").filter(Boolean),
            stat.slice(stat.indexOf("(") + 1, end),
          ),
          confined,
          launcher,
          canWrite:
            parsed === undefined ||
            targets.some((target) => target === undefined || canWriteFolder(parsed, target)),
          commandInFolder:
            marks?.command === true &&
            cwd !== undefined &&
            folders.some((folder) => contains(folder, cwd)),
          environment: marks?.environment,
        } satisfies ProgramRow,
      ];
    });
    // The whole table without scopes, where only the parents tell whose a program is.
    const pids =
      scoped === null
        ? (yield* fileSystem.readDirectory("/proc"))
            .filter((name) => /^\d+$/.test(name))
            .map(Number)
        : [...scoped];
    const rows = yield* Effect.forEach(
      pids,
      (pid) => readRow(pid).pipe(Effect.orElseSucceed(() => [])),
      { concurrency: 16 },
    );
    return selectPrograms(rows.flat(), process.pid, scoped);
  });
});

const MacCoalitions = Schema.fromJsonString(
  Schema.Struct({ boot: Schema.String, ids: Schema.Array(Schema.String) }),
);
const encodeMacCoalitions = Schema.encodeEffect(MacCoalitions);
const decodeMacCoalitions = Schema.decodeUnknownEffect(MacCoalitions);

const makeMac = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const own = yield* HostProcess.Environment;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const file = path.join(stateDir, "agent-coalitions.json");

  // Programs can outlive Fox, and its next start has another coalition.
  const coalitions = yield* Effect.gen(function* () {
    const { stdout } = yield* runner.run({
      command: "/usr/sbin/sysctl",
      args: ["-n", "kern.bootsessionuuid"],
      timeout: "5 seconds",
    });
    const boot = stdout.trim();
    const current = (yield* MacSandbox.readMacSandboxes([process.pid], []))?.get(process.pid);
    if (current === undefined || boot === "") return undefined;
    const known = yield* fileSystem.readFileString(file).pipe(
      Effect.flatMap(decodeMacCoalitions),
      Effect.orElseSucceed(() => ({ boot, ids: [] })),
    );
    const ids = [...new Set([...(known.boot === boot ? known.ids : []), current.coalition])];
    yield* fileSystem.makeDirectory(stateDir, { recursive: true });
    yield* fileSystem.writeFileString(file, yield* encodeMacCoalitions({ boot, ids }));
    return new Set(ids);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not record which programs belong to Fox", { cause }).pipe(
        Effect.as(undefined),
      ),
    ),
  );

  return Effect.fn("folderPrograms.mac")(function* (folders: ReadonlyArray<string>) {
    const { stdout } = yield* runner.run({
      command: "/bin/ps",
      args: ["-x", "-ww", "-o", "pid=,ppid=,lstart=,command="],
      env: { LC_ALL: "C", TZ: "UTC0" },
      timeout: "5 seconds",
    });
    const listed = stdout.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line);
      return match === null
        ? []
        : [{ pid: +match[1]!, parent: +match[2]!, startedAt: match[3]!, command: match[4]! }];
    });
    const pids = listed.map(({ pid }) => pid);
    const states = yield* MacSandbox.readMacSandboxes(pids, folders);
    if (coalitions === undefined || states === undefined) return undefined;
    const environments = yield* MacProcessEnvironment.readMacProcessEnvironments(pids);
    const rows = listed.flatMap(({ pid, parent, startedAt, command }): Array<ProgramRow> => {
      const state = states.get(pid);
      if (state === undefined || !coalitions.has(state.coalition)) return [];
      const entries = environments.get(pid);
      const marks = entries === undefined ? undefined : readMarks(entries, own);
      const inFolder =
        state.cwd !== undefined && folders.some((folder) => contains(folder, state.cwd!));
      return [
        {
          pid,
          parent,
          startedAt,
          name: programName(command.split(" "), command),
          confined: state.sandboxed,
          launcher: false,
          canWrite: state.canWrite,
          commandInFolder: marks?.command === true && inFolder,
          hiddenInFolder: marks === undefined && inFolder,
          environment: marks?.environment,
        },
      ];
    });
    return selectPrograms(rows, process.pid, null);
  });
});

export type ScanFolderPrograms = (
  folders: ReadonlyArray<string>,
) => Effect.Effect<ReadonlyArray<FolderProgram> | undefined>;

/** Finds the programs of agents that can write in the folders; undefined when that cannot be told. */
export const makeScan = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scan =
    platform === "linux"
      ? yield* makeLinux
      : platform === "darwin"
        ? yield* makeMac
        : // Windows holds agents in jobs, and its sandbox runs them as another user.
          () => Effect.succeed([]);
  return Effect.fn("folderPrograms.scan")(
    function* (folders: ReadonlyArray<string>) {
      const real = yield* Effect.forEach(folders, (folder) =>
        fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder))),
      );
      return yield* scan([...new Set(real)]);
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not list the programs of agents", { cause }).pipe(
        Effect.as(undefined),
      ),
    ),
  ) satisfies ScanFolderPrograms;
});
