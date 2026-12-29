// oxlint-disable effecttsgo/node-builtin-import -- starts real programs that outlive their parent.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as MacProcessEnvironment from "../process/macProcessEnvironment.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as AgentPrograms from "./AgentPrograms.ts";

const thread = ThreadId.make("thread-agent");
const row = (
  pid: number,
  parent: number,
  environment: { thread?: string; terminal?: true } | "hidden" = {},
  other: Partial<AgentPrograms.ProgramRow> = {},
): AgentPrograms.ProgramRow => ({
  pid,
  parent,
  adopts: false,
  systemTool: false,
  environment:
    environment === "hidden"
      ? undefined
      : {
          threadId: environment.thread === undefined ? null : ThreadId.make(environment.thread),
          terminal: environment.terminal === true,
        },
  ...other,
});
const agent = { thread };
const tool = { systemTool: true };

const SERVER = 100;
const base = [
  row(1, 0, "hidden", { adopts: true }),
  row(50, 1),
  row(SERVER, 50),
  row(110, SERVER, agent), // the agent's CLI
  row(111, 110, agent), // what it still holds
];

it.each([
  ["its own program", [row(200, 1, agent)], [200]],
  [
    "what that one started",
    [row(200, 1, agent), row(201, 200), row(202, 201, "hidden")],
    [200, 201, 202],
  ],
  [
    "a system tool above it, whose environment macOS hides",
    [row(200, 1, "hidden", tool), row(201, 200, agent)],
    [200, 201],
  ],
  ["no program without the marker", [row(200, 1), row(201, 200, "hidden", tool)], []],
  [
    "no terminal that the person shares, nor what runs in it",
    [row(200, 1, { thread, terminal: true }), row(201, 200, agent)],
    [],
  ],
  ["nothing below another Fox", [row(200, 1), row(201, 200, agent)], []],
  ["nothing in the person's own terminal app", [row(200, 1, "hidden"), row(201, 200, agent)], []],
  ["nothing that started this Fox", [row(51, 50, agent)], []],
  ["nothing whose parent is not in the list", [row(200, 199, agent)], []],
] as const)("finds of an agent: %s", (_, rows, expected) => {
  const found = AgentPrograms.detachedPrograms([...base, ...rows], [SERVER]);
  expect([...found.keys()].sort()).toEqual(expected);
});

it("finds nothing where this server is init and adopts programs itself", () => {
  const rows = [row(1, 0, {}, { adopts: true }), row(20, 1, agent)];
  expect(AgentPrograms.detachedPrograms(rows, [1]).size).toBe(0);
});

it.effect("reads macOS programs, whose arguments may look like the marker", () => {
  const kernel = new Map([
    [200, `\x02\0\0\0/opt/node\0\0\0node\0dev.js\0PATH=/bin\0T3CODE_THREAD_ID=${thread}\0`],
    [201, `\x02\0\0\0/opt/grep\0grep\0T3CODE_THREAD_ID=${thread}\0PATH=/bin\0`],
    [202, `\x02\0\0\0/bin/sh\0\0sh\0T3CODE_THREAD_ID=${thread}\0`],
  ]);
  return Effect.gen(function* () {
    const read = yield* MacProcessEnvironment.readMacProcessEnvironments([...kernel.keys(), 203]);
    expect(Object.fromEntries(read)).toEqual({
      200: ["PATH=/bin", `T3CODE_THREAD_ID=${thread}`],
      201: ["PATH=/bin"],
    });
  }).pipe(
    Effect.provideService(MacProcessEnvironment.NativeBinding, {
      DataType: {} as never,
      load: (({ paramsValue }: { paramsValue: [Buffer, number, Buffer, Buffer] }) => {
        const [mib, , output, size] = paramsValue;
        const text = kernel.get(mib.readInt32LE(8));
        if (text === undefined) return -1;
        size.writeBigUInt64LE(BigInt(output.write(text)));
        return 0;
      }) as never,
    }),
  );
});

const detach = (environment: Record<string, string>, script = "exec sleep 300") =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const { stdout } = NodeChildProcess.spawnSync(
        "/bin/sh",
        ["-c", 'setsid /bin/sh -c "$1" >/dev/null 2>&1 & echo $!', "sh", script],
        { env: { PATH: "/usr/bin:/bin", ...environment }, encoding: "utf8" },
      );
      return Number(stdout);
    }),
    (pid) =>
      Effect.sync(() => {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // The test ended it.
        }
      }),
  );
const runs = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.live.runIf(HostProcess.Platform.defaultValue() === "linux")(
  "ends real programs that an agent detached, also stubborn ones, and no others",
  () =>
    Effect.gen(function* () {
      const id = `thread-${process.pid}`;
      const own = yield* detach({ T3CODE_THREAD_ID: id });
      const stubborn = yield* detach(
        { T3CODE_THREAD_ID: id },
        "trap '' TERM; while :; do sleep 1; done",
      );
      const other = yield* detach({ T3CODE_THREAD_ID: `${id}-other` });
      const terminal = yield* detach({ T3CODE_THREAD_ID: id, FOX_TERMINAL_ID: "terminal-1" });
      const programs = yield* AgentPrograms.make;
      yield* programs.endDetached((threadId) => Effect.succeed(threadId === id));
      expect([own, stubborn, other, terminal].map(runs)).toEqual([false, false, true, true]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
          Layer.succeed(HostProcess.Platform, "linux"),
        ),
      ),
    ),
);
