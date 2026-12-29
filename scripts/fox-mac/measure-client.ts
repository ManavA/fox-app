import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { run } from "../scenarios/shell.ts";

export function firstContent(fps: number, start: number, content: number) {
  return fps > 0 && start >= 0 && content > start ? ((content - start) * 1000) / fps : null;
}

function tree(parents: Map<number, number>, roots: readonly number[]) {
  const found = new Set(roots);
  for (const parent of found) {
    for (const [pid, ppid] of parents) {
      if (ppid === parent) found.add(pid);
    }
  }
  return found;
}

type Reading = { cpu: number; power: number; bytes: number };

function accumulator() {
  const pids = new Set<number>();
  let peakFootprintBytes = 0;
  let cpu = 0;
  let power = 0;
  return {
    sample(rows: Map<number, Reading>, included: Set<number>) {
      let bytes = 0;
      for (const pid of included) {
        const row = rows.get(pid);
        if (!row) return false;
        pids.add(pid);
        cpu += row.cpu;
        power += row.power;
        bytes += row.bytes;
      }
      peakFootprintBytes = Math.max(peakFootprintBytes, bytes);
      return true;
    },
    result(count: number) {
      return {
        pids: [...pids].sort((a, b) => a - b),
        peakFootprintBytes,
        meanCpuPercent: cpu / count,
        meanPowerScore: power / count,
      };
    },
  };
}

export function summarize(
  raw: string,
  roots: readonly number[],
  servers: readonly number[],
  count: number,
) {
  // macOS top(1) has no preceding interval for the first CPU sample.
  const samples = raw.split(/^\s*PID\s+PPID\s+%?CPU\s+POWER\s+MEM\s*$/m).slice(2);
  if (!roots.length || samples.length !== count || count < 1) return null;
  const all = accumulator();
  const client = accumulator();
  for (const sample of samples) {
    const parents = new Map<number, number>();
    const rows = new Map<number, Reading>();
    for (const line of sample.trim().split("\n")) {
      const [pid, ppid, cpu, power, mem] = line.trim().split(/\s+/);
      if (!pid || !/^\d+$/.test(pid) || !ppid || !/^\d+$/.test(ppid)) continue;
      parents.set(Number(pid), Number(ppid));
      const match = mem?.match(/^(\d+(?:\.\d+)?)([BKMGT]?)[+-]?$/);
      if (!match || !Number.isFinite(Number(cpu)) || !Number.isFinite(Number(power))) continue;
      rows.set(Number(pid), {
        cpu: Number(cpu),
        power: Number(power),
        bytes: Number(match[1]) * 1024 ** "BKMGT".indexOf(match[2] ?? ""),
      });
    }
    const included = tree(parents, [...roots, ...servers]);
    if (!all.sample(rows, included)) return null;
    for (const pid of tree(parents, servers)) included.delete(pid);
    if (!roots.every((pid) => included.has(pid)) || !client.sample(rows, included)) return null;
  }
  return { all: all.result(count), client: client.result(count) };
}

const positive = Schema.Int.check(Schema.isGreaterThan(0));
const command = Command.make(
  "measure-client",
  {
    app: Argument.Directory("app", { mustExist: true }),
    pid: Flag.Int("pid").pipe(
      Flag.withSchema(positive),
      Flag.atMost(32),
      Flag.withDescription(
        "Main PID and any detached client helpers. Defaults to matching the bundle executable.",
      ),
    ),
    server: Flag.Int("server").pipe(
      Flag.withSchema(positive),
      Flag.atMost(32),
      Flag.withDescription(
        "Server tree to include in all and subtract from client. Repeat for each server.",
      ),
    ),
    seconds: Flag.Int("seconds").pipe(
      Flag.withSchema(positive.check(Schema.isLessThanOrEqualTo(120))),
      Flag.withDefault(30),
    ),
    fps: Flag.Finite("fps").pipe(
      Flag.withDefault(0),
      Flag.withDescription("Constant recording frame rate."),
    ),
    start: Flag.Int("start-frame").pipe(
      Flag.withDefault(0),
      Flag.withDescription("Frame of launch in the recording."),
    ),
    content: Flag.Int("content-frame").pipe(
      Flag.withDefault(0),
      Flag.withDescription("First frame with usable content."),
    ),
  },
  Effect.fn("measureClient")(function* ({ app, pid, server, seconds, fps, start, content }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const bundle = yield* fs.realPath(app);
    const plist = path.join(bundle, "Contents", "Info.plist");
    const field = (key: string) =>
      run("/usr/bin/plutil", ["-extract", key, "raw", plist]).pipe(
        Effect.map(({ stdout }) => stdout.trim()),
      );
    const executable = yield* field("CFBundleExecutable");
    const version = yield* field("FoxReleaseVersion").pipe(
      Effect.catch(() => field("CFBundleShortVersionString")),
      Effect.orElseSucceed(() => null),
    );
    const disk = yield* run("/usr/bin/du", ["-sk", bundle]);
    const roots = pid.length
      ? pid
      : yield* run("/bin/ps", ["-axww", "-o", "pid=,comm="]).pipe(
          Effect.map(({ stdout }) =>
            stdout.split("\n").flatMap((line) => {
              const m = line.trim().match(/^(\d+)\s+(.+)$/);
              return m?.[2] === path.join(bundle, "Contents", "MacOS", executable)
                ? [Number(m[1])]
                : [];
            }),
          ),
          Effect.orElseSucceed(() => []),
        );
    const usage = roots.length
      ? yield* run("/usr/bin/top", [
          "-l",
          String(seconds + 1),
          "-s",
          "1",
          "-stats",
          "pid,ppid,cpu,power,mem",
        ]).pipe(
          Effect.map(({ stdout }) => summarize(stdout, roots, server, seconds)),
          Effect.orElseSucceed(() => null),
        )
      : null;
    const firstContentMs = firstContent(fps, start, content);
    yield* Console.log(
      JSON.stringify(
        {
          executable,
          version,
          allocatedKiB: Number.parseInt(disk.stdout, 10),
          firstContentMs,
          startupNote:
            firstContentMs === null
              ? "Needs a window and launch/content frames at known fps."
              : undefined,
          roots,
          server,
          samples: usage ? seconds : 0,
          usage,
          samplingNote: !roots.length
            ? "No matching running process visible. Check process access or pass --pid."
            : !usage
              ? "Incomplete top data. Check process access, POWER support and PID lifetime."
              : !server.length
                ? "No server separated. Client includes every descendant."
                : undefined,
          energyUnit: "macOS top POWER score (relative, not joules)",
        },
        null,
        2,
      ),
    );
  }),
);

if (import.meta.main) {
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
