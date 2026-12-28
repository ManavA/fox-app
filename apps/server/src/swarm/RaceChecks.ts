import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import {
  commandLine,
  commandRunsInsideCheckout,
  isCompoundCheck,
  isReadOnlyCommand,
  recordedCheckKind,
} from "@t3tools/shared/recorded-checks";
import { isAbsolutePath, resolveWorkspaceFilePath } from "@t3tools/shared/path";
import * as DateTime from "effect/DateTime";
import { FoxReadyResult } from "@t3tools/contracts/fox";
import type { RaceEvidence } from "@t3tools/contracts/swarm";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ProcessRunner } from "../processRunner.ts";
import * as Schema from "effect/Schema";
import type { FoxWorkspace } from "../project/FoxWorkspace.ts";

export function recordedRaceChecks(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  checkout: string,
  completedAt: DateTime.Utc,
) {
  if (items.some(({ deferredWork }) => deferredWork !== undefined)) return undefined;
  const lastChange = items.reduce((latest, item) => {
    if (item.type !== "file_change" || item.toolNonExecutionKind !== undefined) return latest;
    const at = item.completedAt ?? item.startedAt;
    return at === null ? latest : Math.max(latest, DateTime.toEpochMillis(at));
  }, -Infinity);
  const ending = DateTime.toEpochMillis(completedAt);
  const executions = items.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { type: "command_execution" }> =>
      item.type === "command_execution" &&
      item.toolNonExecutionKind === undefined &&
      (item.startedAt === null || DateTime.toEpochMillis(item.startedAt) <= ending),
  );
  const lastWrite = executions.reduce<{ id: string; at: number; previous: number } | undefined>(
    (latest, item) => {
      const line = commandLine(item.input);
      if (
        isReadOnlyCommand(line) ||
        /^git status(?: (?:--short|--porcelain(?:=v[12])?|-s|--branch|-b))*$/.test(line)
      )
        return latest;
      const at = item.completedAt === null ? Infinity : DateTime.toEpochMillis(item.completedAt);
      if (latest === undefined || at >= latest.at) {
        return { id: item.id, at, previous: latest?.at ?? -Infinity };
      }
      if (at > latest.previous) latest.previous = at;
      return latest;
    },
    undefined,
  );
  const commands = new Set<string>();
  const failures = new Set<string>();
  for (const item of executions) {
    let input = commandLine(item.input);
    let cwd = item.cwd;
    const cd = /^cd +(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|]+)) +&& +/.exec(input);
    if (cd) {
      const directory = cd[1] ?? cd[2] ?? cd[3]!;
      if (/[$~`\\]/.test(directory)) continue;
      if (!isAbsolutePath(directory) && cwd === undefined) continue;
      const resolved = resolveWorkspaceFilePath(directory, cwd ?? checkout);
      if (/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(directory)) continue;
      cwd = resolved;
      input = input.slice(cd[0].length);
    }
    if (
      item.completedAt !== null &&
      DateTime.toEpochMillis(item.completedAt) <= ending &&
      item.startedAt !== null &&
      DateTime.toEpochMillis(item.startedAt) >
        Math.max(
          lastChange,
          (lastWrite?.id === item.id ? lastWrite.previous : lastWrite?.at) ?? -Infinity,
        ) &&
      item.exitCode !== undefined &&
      (item.exitCode === 0 || !isCompoundCheck(input)) &&
      cwd !== undefined &&
      recordedCheckKind(input) !== null &&
      commandRunsInsideCheckout(input, cwd, checkout)
    ) {
      const command = input;
      commands.add(command);
      if (item.exitCode !== 0) failures.add(command);
    }
  }
  const checkCommands = [...commands];
  if (checkCommands.length === 0) return undefined;
  const failedChecks = [...failures];
  return {
    checks: failedChecks.length > 0 ? ("failed" as const) : ("passed" as const),
    failedChecks,
    checkCommands,
  };
}

const CheckOutput = Schema.Struct({
  failed: Schema.Array(Schema.Union([Schema.String, Schema.Struct({ name: Schema.String })])),
});
const parseOutput = Schema.decodeUnknownOption(Schema.fromJsonString(CheckOutput));

type CheckEvidence = Pick<
  RaceEvidence,
  "checks" | "failedChecks" | "callers" | "checkCommands" | "checkReason"
>;

const PackageScripts = Schema.Struct({
  scripts: Schema.Struct({ test: Schema.String }),
});
const readPackageScripts = Schema.decodeUnknownOption(Schema.fromJsonString(PackageScripts));

const projectTestCommand = Effect.fn("RaceChecks.projectTestCommand")(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = (name: string) =>
    fs.exists(path.join(cwd, name)).pipe(Effect.orElseSucceed(() => false));
  const read = (name: string) =>
    fs.readFileString(path.join(cwd, name)).pipe(Effect.orElseSucceed(() => ""));
  const pkg = readPackageScripts(yield* read("package.json"));
  if (pkg._tag === "Some") {
    const test = pkg.value.scripts.test.trim();
    if (test && !/^echo\s+["']?Error: no test specified(?:["']|\s|$)/i.test(test))
      return { command: "npm", args: ["test"], env: { npm_config_offline: "true" } };
  }
  if (yield* exists("Cargo.toml")) return { command: "cargo", args: ["test", "--offline"] };
  if (yield* exists("go.mod"))
    return {
      command: "go",
      args: ["test", "./..."],
      env: { GOPROXY: "off", GOSUMDB: "off", GOTOOLCHAIN: "local" },
    };
  if (
    (yield* exists("pytest.ini")) ||
    (yield* exists(".pytest.ini")) ||
    /^\s*\[(?:tool\.pytest(?:\.ini_options)?|pytest)\]\s*$/m.test(yield* read("pyproject.toml")) ||
    /^\s*\[tool:pytest\]\s*$/m.test(yield* read("setup.cfg")) ||
    /^\s*\[pytest\]\s*$/m.test(yield* read("tox.ini"))
  )
    return { command: "pytest", args: [] };
});

export const checkRaceResult = Effect.fn("RaceChecks.check")(function* (
  fox: FoxWorkspace["Service"] | undefined,
  cwd: string,
  base: string,
  recorded: ReturnType<typeof recordedRaceChecks>,
  files: number,
  allowProjectTest: boolean,
) {
  const ready = yield* (
    fox
      ?.share(cwd, ["ready", "--base", base, "--json"], FoxReadyResult, true)
      .pipe(Effect.orElseSucceed(() => null)) ?? Effect.succeed(null)
  );
  const callers =
    ready === null ||
    ready.callers.status === "unknown" ||
    ready.callers.status === "not_run" ||
    ready.callers.status === "not_needed"
      ? null
      : ready.callers.untouched;
  const evidence = (fields: Omit<CheckEvidence, "callers">, checkOutput?: string) => ({
    evidence: { ...fields, callers } satisfies CheckEvidence,
    ...(checkOutput === undefined ? {} : { checkOutput }),
  });
  if (recorded !== undefined) return evidence(recorded);
  if (
    fox &&
    files > 0 &&
    (ready?.tests.selected ?? 0) > 0 &&
    ready?.tests.status !== "not_needed"
  ) {
    const checkCommands = ["fox tests diff --run"];
    const result = yield* fox.inspect(cwd).pipe(
      Effect.flatMap(({ executable }) => fox.testDiff(executable, cwd, base)),
      Effect.orElseSucceed(() => null),
    );
    if (result === null || result.code === null || result.timedOut) {
      return evidence({
        checks: "unavailable",
        failedChecks: [],
        checkCommands,
        checkReason: result?.timedOut ? "timed-out" : "cannot-start",
      });
    }
    if (result.code === 0) return evidence({ checks: "passed", failedChecks: [], checkCommands });
    const output = parseOutput(result.stdout);
    if (output._tag === "None" && result.code !== 1)
      return evidence({
        checks: "unavailable",
        failedChecks: [],
        checkCommands,
        checkReason: "cannot-start",
      });
    return evidence({
      checks: "failed",
      checkCommands,
      failedChecks:
        output._tag === "Some"
          ? output.value.failed.map((failure) =>
              typeof failure === "string" ? failure : failure.name,
            )
          : ["Fox tests"],
    });
  }

  const declaration = yield* projectTestCommand(cwd);
  if (!declaration)
    return evidence({ checks: "none", failedChecks: [], checkReason: "no-test-command" });
  if (!allowProjectTest)
    return evidence({ checks: "unavailable", failedChecks: [], checkReason: "needs-permission" });
  const runner = yield* ProcessRunner;
  const command = [declaration.command, ...declaration.args].join(" ");
  const checkCommands = [command];
  const maxOutputBytes = 32 * 1024;
  const partialOutput = new Uint8Array(maxOutputBytes);
  let outputLength = 0;
  const keepChunk = (chunk: Uint8Array) => {
    const kept = chunk.subarray(0, maxOutputBytes - outputLength);
    partialOutput.set(kept, outputLength);
    outputLength += kept.length;
  };
  const result = yield* runner
    .run({
      ...declaration,
      cwd,
      timeout: "2 minutes",
      maxOutputBytes,
      onStdoutChunk: keepChunk,
      onStderrChunk: keepChunk,
      truncatedMarker: "\n…",
      outputMode: "truncate",
    })
    .pipe(Effect.result);
  if (result._tag === "Failure" || result.success.code === null) {
    return evidence(
      {
        checks: "unavailable",
        failedChecks: [],
        checkCommands,
        checkReason:
          result._tag === "Failure" && result.failure._tag === "ProcessTimeoutError"
            ? "timed-out"
            : "cannot-start",
      },
      outputLength === 0
        ? undefined
        : new TextDecoder().decode(partialOutput.subarray(0, outputLength)),
    );
  }
  const { code, stdout, stderr } = result.success;
  return evidence(
    {
      checks: code === 0 ? "passed" : "failed",
      checkCommands,
      failedChecks: code === 0 ? [] : [command],
    },
    [stdout, stderr].filter(Boolean).join("\n"),
  );
});
