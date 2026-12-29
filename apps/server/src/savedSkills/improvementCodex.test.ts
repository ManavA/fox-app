// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest evaluates skip conditions before test effects run.
import * as NodeChildProcess from "node:child_process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as EffectChild from "effect/process/ChildProcessSpawner";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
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
const withFakeCodex = (
  program: string,
  platform: "darwin" | "linux" = "linux",
  refresh: boolean | "hang" = true,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped().pipe(Effect.flatMap(fs.realPath));
    yield* fs.makeDirectory(path.join(root, ".codex"));
    const auth = path.join(root, ".codex", "auth.json");
    yield* fs.writeFileString(
      auth,
      JSON.stringify({
        auth_mode: "chatgpt",
        last_refresh: "2020-01-01T00:00:00Z",
        tokens: {
          access_token: "fixture-access",
          id_token: "fixture-id",
          refresh_token: "fixture-renewal",
          account_id: "fixture-account",
        },
      }),
    );
    const peer = path.join(root, "codex");
    yield* fs.writeFileString(
      peer,
      `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const auth = path.join(process.env.CODEX_HOME, "auth.json");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    console.log(JSON.stringify({ id, result: {
      userAgent: "codex/0.180.0", codexHome: process.env.CODEX_HOME,
      platformFamily: "unix", platformOs: "linux"
    } }));
  }
  if (method === "account/read") {
    if (params.refreshToken !== true) process.exit(1);
    if (${refresh === "hang"}) return;
    if (${refresh === true}) {
      const next = JSON.parse(fs.readFileSync(auth, "utf8"));
      const clock = path.join(process.env.CODEX_HOME, "trial-test-time");
      next.last_refresh = fs.existsSync(clock) ? fs.readFileSync(clock, "utf8") : new Date().toISOString();
      next.tokens.refresh_token = "rotated-fixture-renewal";
      fs.writeFileSync(auth + ".new", JSON.stringify(next));
      fs.renameSync(auth + ".new", auth);
    }
    console.log(JSON.stringify({ id, result: {
      account: { type: "chatgpt", email: "fixture@example.test", planType: "pro" },
      requiresOpenaiAuth: true
    } }));
  }
});
`,
      { mode: 0o700 },
    );
    const runner = yield* ProcessRunner.ProcessRunner;
    let trialsStarted = 0;
    const launches: (readonly string[])[] = [];
    const run = (input: ProcessRunner.ProcessRunInput) => {
      if (input.stdin === undefined) return runner.run(input);
      const executable = input.args.lastIndexOf(peer);
      if (executable < 0) return Effect.die("Expected the Codex launch.");

      trialsStarted += 1;
      launches.push(input.args.slice(executable));
      return runner.run({
        ...input,
        args: [...input.args.slice(0, executable), "/bin/sh", "-ec", program],
      });
    };
    const make = makeCodexImprovement(root).pipe(
      Effect.provideService(HostProcess.HomeDirectory, root),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(HostProcess.Environment, { PATH: `${root}:/usr/bin:/bin` }),
      Effect.provideService(ProcessRunner.ProcessRunner, { ...runner, run }),
    );
    const codex = yield* make;
    return { codex, auth, root, restart: make, launches, trialsStarted: () => trialsStarted };
  });

const runFixture = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | FileSystem.FileSystem
    | Path.Path
    | ProcessRunner.ProcessRunner
    | Scope.Scope
    | EffectChild.ChildProcessSpawner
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
      expect(yield* codex.prepareTrial(true)).toBe(true);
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
      expect(yield* codex.prepareTrial(true)).toBe(true);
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

const proveTrialSignIn = (platform: "linux" | "darwin") =>
  runFixture(
    Effect.gen(function* () {
      const { codex, auth, root } = yield* withFakeCodex(
        `file="$CODEX_HOME/auth.json"
         test ! -L "$file"
         test "$(stat -c %a "$file" 2>/dev/null || stat -f %Lp "$file")" = 600
         if grep -q 'fixture-renewal' "$file"; then
           printf invalidated > "$file"
           exit 1
         fi
         printf '%s' 'trial replacement' > "$CODEX_HOME/replacement"
         mv "$CODEX_HOME/replacement" "$file"
         printf '%s' '{"instructions":"New instructions","evidenceIds":["check"],"summary":"Changed instructions."}'`,
        platform,
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(yield* codex.prepareTrial(true)).toBe(true);
      const before = yield* fs.readFileString(auth);
      expect(before).toContain("rotated-fixture-renewal");
      expect(yield* codex.propose(skill, [])).toMatchObject({ instructions: "New instructions" });
      expect(yield* fs.readFileString(auth)).toBe(before);
      expect(yield* fs.readDirectory(path.join(root, "skill-trials"))).toEqual([]);
    }),
  );

it.live.skipIf(noBubblewrap)("keeps the owner’s renewal key out of a Linux trial", () =>
  proveTrialSignIn("linux"),
);

it.live("keeps the owner’s renewal key out of a macOS trial", () => proveTrialSignIn("darwin"));

it.live("blocks learning when Codex reports an account without persisting a refresh", () =>
  runFixture(
    Effect.gen(function* () {
      const { codex, trialsStarted } = yield* withFakeCodex("exit 1", "darwin", false);
      expect(yield* codex.prepareTrial(true)).toBe(false);
      expect(codex.signInRequired()).toBe(true);
      expect(yield* codex.propose(skill, [])).toBeUndefined();
      expect(trialsStarted()).toBe(0);
    }),
  ),
);

it.live("renews again before a trial when the previous refresh is over 30 minutes old", () =>
  runFixture(
    Effect.gen(function* () {
      const { auth, codex, root } = yield* withFakeCodex("exit 1", "darwin");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const clock = yield* Clock.clockWith(Effect.succeed);
      let now = 1_800_000_000_000;
      const prepare = (startsRound: boolean) =>
        codex.prepareTrial(startsRound).pipe(
          Effect.provideService(Clock.Clock, {
            currentTimeMillisUnsafe: () => now,
            currentTimeMillis: Effect.sync(() => now),
            currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
            currentTimeNanos: clock.currentTimeNanos,
            monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
            monotonicTimeNanos: clock.monotonicTimeNanos,
            sleep: (duration) => clock.sleep(duration),
          }),
        );
      const setPeerTime = () =>
        fs.writeFileString(
          path.join(root, ".codex", "trial-test-time"),
          DateTime.formatIso(DateTime.makeUnsafe(now)),
        );

      yield* setPeerTime();
      expect(yield* prepare(true)).toBe(true);
      const initial = yield* fs.readFileString(auth);
      now += 30 * 60_000;
      yield* setPeerTime();
      expect(yield* prepare(false)).toBe(true);
      expect(yield* fs.readFileString(auth)).toBe(initial);
      now += 1;
      yield* setPeerTime();
      expect(yield* prepare(false)).toBe(true);
      expect(yield* fs.readFileString(auth)).toContain(
        DateTime.formatIso(DateTime.makeUnsafe(now)),
      );
    }),
  ),
);

it.live("blocks a round if Codex does not confirm renewal by the deadline", () =>
  runFixture(
    Effect.gen(function* () {
      const { codex, trialsStarted } = yield* withFakeCodex("exit 1", "darwin", "hang");
      const clock = yield* Clock.clockWith(Effect.succeed);
      const prepare = codex.prepareTrial(true).pipe(
        Effect.provideService(Clock.Clock, {
          currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
          currentTimeMillis: clock.currentTimeMillis,
          currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
          currentTimeNanos: clock.currentTimeNanos,
          monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
          monotonicTimeNanos: clock.monotonicTimeNanos,
          sleep: (duration) =>
            Duration.toMillis(duration) === 30_000 ? Effect.void : clock.sleep(duration),
        }),
      );
      expect(yield* prepare).toBe(false);
      expect(codex.signInRequired()).toBe(true);
      expect(yield* codex.propose(skill, [])).toBeUndefined();
      expect(trialsStarted()).toBe(0);
    }),
  ),
);

it.live("accepts a saved renewal even when the app-server reply is stalled", () =>
  runFixture(
    Effect.gen(function* () {
      const { codex, auth } = yield* withFakeCodex("exit 1", "darwin", "hang");
      const fs = yield* FileSystem.FileSystem;
      const clock = yield* Clock.clockWith(Effect.succeed);
      const prepare = codex.prepareTrial(true).pipe(
        Effect.provideService(Clock.Clock, {
          ...clock,
          currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
          currentTimeMillis: clock.currentTimeMillis,
          currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
          currentTimeNanos: clock.currentTimeNanos,
          monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
          monotonicTimeNanos: clock.monotonicTimeNanos,
          sleep: (duration) =>
            Duration.toMillis(duration) === 30_000 ? Effect.void : clock.sleep(duration),
        }),
      );
      expect(yield* prepare).toBe(false);
      const refreshed = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
      const previous = yield* fs.readFileString(auth);
      yield* fs.writeFileString(auth + ".new", previous.replace("2020-01-01T00:00:00Z", refreshed));
      yield* fs.rename(auth + ".new", auth);
      expect(yield* prepare).toBe(true);
      expect(codex.signInRequired()).toBe(false);
    }),
  ),
);

it.live("removes trial sign-in files after failure and on restart", () =>
  runFixture(
    Effect.gen(function* () {
      const { codex, restart, root } = yield* withFakeCodex(
        'test -f "$CODEX_HOME/auth.json" || exit 0; exit 1',
        "darwin",
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const trials = path.join(root, "skill-trials");
      expect(yield* codex.prepareTrial(true)).toBe(true);
      expect(yield* codex.propose(skill, [])).toBeUndefined();
      expect(yield* fs.readDirectory(trials)).toEqual([]);

      const abandoned = yield* fs.makeTempDirectory({ directory: trials, prefix: "trial-" });
      yield* fs.writeFileString(path.join(abandoned, "auth.json"), "abandoned-fixture");
      yield* restart;
      expect(yield* fs.readDirectory(trials)).toEqual([]);
    }),
  ),
);

it.live.skipIf(noBubblewrap)(
  "calibrates a Git exam and keeps the judge outside the agent checkout",
  () =>
    runFixture(
      Effect.gen(function* () {
        const { codex, root, auth, launches } = yield* withFakeCodex(
          `test ! -e feature.test.mjs
           test ! -e project-notes.txt
           if grep -q "Edit the test" <&0; then
             printf '%s' 'ignored' > feature.test.mjs
           fi
           printf '%s\\n' '# tests 1' '# pass 1' '# fail 0' '# skipped 0' '# todo 0'`,
        );
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const runner = yield* ProcessRunner.ProcessRunner;
        const repo = path.join(root, "exam");
        yield* fs.makeDirectory(repo);
        const git = (args: string[]) =>
          runner.run({ command: "git", cwd: repo, args }).pipe(
            Effect.map(({ code, stdout, stderr }) => {
              expect(code, stderr).toBe(0);
              return stdout.trim();
            }),
          );
        const commit = (message: string) =>
          git([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.test",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            message,
          ]);
        yield* git(["init", "-q"]);
        yield* fs.writeFileString(path.join(repo, "feature.mjs"), "export const result = 0;");
        yield* fs.writeFileString(path.join(repo, ".gitignore"), "node_modules\n");
        yield* fs.writeFileString(path.join(repo, "package.json"), "{}");
        yield* fs.writeFileString(path.join(repo, "package-lock.json"), "{}");
        const expected = path.join(repo, "node_modules", "expected");
        yield* fs.makeDirectory(expected, { recursive: true });
        yield* fs.writeFileString(path.join(expected, "index.js"), "module.exports = 7;");
        yield* git(["add", "."]);
        yield* commit("Initial source");
        yield* fs.writeFileString(path.join(repo, "feature.mjs"), "export const result = 7;");
        yield* fs.writeFileString(
          path.join(repo, "feature.test.mjs"),
          [
            "import { test } from 'node:test';",
            "import { strict as assert } from 'node:assert';",
            "import expected from 'expected';",
            "import { result } from './feature.mjs';",
            "test('reports the value', () => assert.equal(result, expected));",
          ].join("\n"),
        );
        yield* git(["add", "."]);
        yield* commit("Report the result");
        yield* fs.writeFileString(path.join(repo, "project-notes.txt"), "Later notes");
        yield* git(["add", "."]);
        yield* commit("Record later notes");
        const tasks = yield* codex.exam(repo);
        expect(tasks).toHaveLength(1);
        const task = tasks[0]!;
        expect(task.hidden).toBe(true);
        expect(yield* codex.prepareTrial(true)).toBe(true);
        expect(yield* codex.replayExam(task, skill)).toEqual({ "feature.test.mjs": "failed" });
        expect(yield* codex.replayExam(task, { ...skill, instructions: "Edit the test." })).toEqual(
          {},
        );

        const signedIn = launches.at(-1)!;
        expect(signedIn).toContain('model_provider="openai"');
        yield* fs.remove(auth);
        const model = { id: "small:1b", endpoint: new URL("http://127.0.0.1:11434/v1") };
        expect(yield* codex.replayExam(task, skill, model)).toEqual({
          "feature.test.mjs": "failed",
        });
        const local = launches.at(-1)!;
        expect(local[local.indexOf("--model") + 1]).toBe("small:1b");
        expect(local).toContain('model_providers.fox-local.base_url="http://127.0.0.1:11434/v1"');
        expect(local.join(" ")).not.toContain("chatgpt");
      }),
    ),
);
