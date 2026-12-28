// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest evaluates skip conditions before test effects run.
import * as NodeChildProcess from "node:child_process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as ProcessRunner from "../processRunner.ts";
import { makeCodexImprovement } from "./improvementCodex.ts";

const { error } = NodeChildProcess.spawnSync("bwrap", ["--version"]);
const noBubblewrap = error !== undefined && "code" in error && error.code === "ENOENT";
const skill = { name: "test", description: "Test", instructions: "Follow the task." };
const withFakeCodex = (program: string, platform: "darwin" | "linux" = "linux") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* fs.makeDirectory(path.join(root, ".codex"));
    yield* fs.writeFileString(path.join(root, ".codex", "auth.json"), "{}");
    const runner = yield* ProcessRunner.ProcessRunner;
    const run = (input: ProcessRunner.ProcessRunInput) => {
      if (input.stdin === undefined) return runner.run(input);
      const executable = input.args.indexOf("codex");
      if (executable < 0) return Effect.die("Expected the Codex launch.");

      return runner.run({
        ...input,
        args: [...input.args.slice(0, executable), "/bin/sh", "-ec", program],
      });
    };
    const codex = yield* makeCodexImprovement(root).pipe(
      Effect.provideService(HostProcess.HomeDirectory, root),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(ProcessRunner.ProcessRunner, { ...runner, run }),
    );
    return { codex, root };
  });

const runFixture = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | Path.Path | ProcessRunner.ProcessRunner | Scope.Scope
  >,
) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  );

it.live.skipIf(noBubblewrap)("gives Codex a writable temporary home", () =>
  runFixture(
    Effect.gen(function* () {
      const { codex, root } = yield* withFakeCodex(
        `test -f "$CODEX_HOME/auth.json"
       printf 'state' > "$CODEX_HOME/state"
       printf '%s' '{"instructions":"New instructions","evidenceIds":["check"],"summary":"Changed instructions."}'`,
      );
      expect(yield* codex.propose(skill, [])).toMatchObject({ instructions: "New instructions" });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(yield* fs.exists(path.join(root, ".codex", "state"))).toBe(false);
    }),
  ),
);

it.live.skipIf(noBubblewrap)("counts real Node test passes and failures", () =>
  runFixture(
    Effect.gen(function* () {
      const { codex, root } = yield* withFakeCodex("exit 0");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runner = yield* ProcessRunner.ProcessRunner;
      const repo = path.join(root, "repo");
      yield* fs.makeDirectory(repo);
      const git = (args: string[]) =>
        runner
          .run({ command: "git", cwd: repo, args })
          .pipe(Effect.map(({ code, stderr }) => expect(code, stderr).toBe(0)));
      yield* git(["init", "-q"]);
      yield* fs.writeFileString(
        path.join(repo, "passing.test.mjs"),
        "import { test } from 'node:test'; test('passes', () => {});",
      );
      yield* fs.writeFileString(
        path.join(repo, "failing.test.mjs"),
        "import { test } from 'node:test'; test('fails', () => { throw new Error('failed'); });",
      );
      yield* git(["add", "."]);
      yield* git([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-qm",
        "Fixture",
      ]);
      expect(
        yield* codex.replay(
          {
            id: "task",
            hidden: false,
            root: repo,
            baseline:
              "refs/heads/" +
              (yield* runner.run({
                command: "git",
                cwd: repo,
                args: ["branch", "--show-current"],
              })).stdout.trim(),
            prompt: "Run the checks.",
            selection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
            rolledBack: false,
            results: {},
            tests: ["passing.test.mjs", "failing.test.mjs"],
            evidence: [],
            finishedAt: 0,
          },
          skill,
        ),
      ).toEqual({ "passing.test.mjs": "passed", "failing.test.mjs": "failed" });
    }),
  ),
);

it.live("preserves a macOS credential refresh through the temporary home link", () =>
  runFixture(
    Effect.gen(function* () {
      const { codex, root } = yield* withFakeCodex(
        `auth=$(readlink "$CODEX_HOME/auth.json")
       printf '%s' 'updated fixture' > "$CODEX_HOME/replacement"
       mv "$CODEX_HOME/replacement" "$auth"
       printf '%s' '{"instructions":"New instructions","evidenceIds":["check"],"summary":"Changed instructions."}'`,
        "darwin",
      );
      expect(yield* codex.propose(skill, [])).toMatchObject({ instructions: "New instructions" });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(yield* fs.readFileString(path.join(root, ".codex", "auth.json"))).toBe(
        "updated fixture",
      );
    }),
  ),
);
