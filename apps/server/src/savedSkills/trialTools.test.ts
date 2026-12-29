// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest evaluates skip conditions before test effects run.
import * as NodeChildProcess from "node:child_process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { trialCommand } from "./improvementSandbox.ts";
import { makeTrialTools } from "./trialTools.ts";

const platform = HostProcess.Platform.defaultValue();
const sandbox =
  platform === "darwin"
    ? ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)", "/usr/bin/true"]
    : ["bwrap", "--version"];
const noSandbox = NodeChildProcess.spawnSync(sandbox[0]!, sandbox.slice(1)).status !== 0;

const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const home = yield* fs.makeTempDirectoryScoped().pipe(Effect.flatMap(fs.realPath));
  const write = (file: string, contents: string, mode = 0o600) =>
    fs
      .makeDirectory(path.dirname(path.join(home, file)), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(path.join(home, file), contents, { mode })));
  const start = (PATH: string) => {
    if (platform !== "linux" && platform !== "darwin") return Effect.die("Unsupported platform");
    return makeTrialTools(platform).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, { HOME: home, PATH }),
    );
  };
  return { fs, path, runner, home, write, start };
});
const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  );

const installs = [
  { manager: "nvm", prefix: ".nvm/versions/node/v24.1.0", entry: undefined },
  { manager: "fnm", prefix: "fnm data/node-versions/v24.1.0/installation", entry: "link" },
  { manager: "volta", prefix: ".volta/tools/image/node/24.1.0", entry: "shim" },
  { manager: "mise", prefix: ".local/share/mise/installs/node/24.1.0", entry: "shim" },
  { manager: "Homebrew", prefix: "brew/Cellar/node/24.1.0", entry: "link" },
] as const;

it.live.skipIf(noSandbox)(
  "runs a check with Node.js from a version manager and keeps the rest of the home closed",
  () =>
    provide(
      Effect.gen(function* () {
        const { fs, path, runner, home, write, start } = yield* makeHome;
        const original = path.join(home, "node-program");
        yield* fs.copyFile(process.execPath, original);
        yield* fs.chmod(original, 0o755);
        yield* write("private.txt", "secret");
        yield* write(".zshrc", "exit 9");
        yield* write(".bashrc", "exit 9");
        const trial = path.join(home, "state", "trial");
        yield* fs.makeDirectory(trial, { recursive: true });
        yield* fs.writeFileString(
          path.join(trial, "check.mjs"),
          `import { readFileSync } from "node:fs";
           let closed = false;
           try { readFileSync(process.argv[2]); } catch { closed = true; }
           let fixed = false;
           try { (await import("node:fs")).writeFileSync(process.execPath, ""); } catch { fixed = true; }
           console.log(JSON.stringify([process.execPath, closed, fixed]));`,
        );
        for (const { manager, prefix, entry } of installs) {
          const node = path.join(home, prefix, "bin", "node");
          yield* write(
            path.join(prefix, "lib/node_modules/npm/bin/npm-cli.js"),
            '#!/usr/bin/env node\nconsole.log("npm of " + process.execPath);',
            0o755,
          );
          yield* fs.makeDirectory(path.dirname(node), { recursive: true });
          yield* fs.link(original, node);
          yield* fs.symlink(
            "../lib/node_modules/npm/bin/npm-cli.js",
            path.join(home, prefix, "bin", "npm"),
          );
          let directory = path.dirname(node);
          if (entry) {
            directory = path.join(home, `${manager}-entry`);
            yield* fs.makeDirectory(directory);
            if (entry === "link") yield* fs.symlink(node, path.join(directory, "node"));
            else {
              yield* write(`${manager}-entry/node`, `#!/bin/sh\nexec "${node}" "$@"\n`, 0o755);
            }
          }
          const tools = yield* (yield* start(`${directory}:/usr/bin:/bin`)).node;
          expect(tools, manager).toBeDefined();
          const judge = (args: string[]) =>
            runner.run({
              ...trialCommand(
                platform === "darwin" ? "darwin" : "linux",
                { kind: "judge", cwd: trial, home, temp: trial, writable: false, tools },
                args,
              ),
              cwd: trial,
            });
          const result = yield* judge(["node", "check.mjs", path.join(home, "private.txt")]);
          expect(result.stderr, manager).toBe("");
          expect(JSON.parse(result.stdout), manager).toEqual([node, true, true]);
          if (manager !== "Homebrew") {
            expect((yield* judge(["npm"])).stdout.trim(), manager).toBe(`npm of ${node}`);
          }
        }
      }),
    ),
);

it.live("finds Codex behind npm, a standalone folder and version managers", () =>
  provide(
    Effect.gen(function* () {
      const { fs, path, home, write, start } = yield* makeHome;
      const name = `codex-${platform}-${yield* HostProcess.Architecture}`;
      const target = {
        "codex-linux-x64": "x86_64-unknown-linux-musl",
        "codex-linux-arm64": "aarch64-unknown-linux-musl",
        "codex-darwin-x64": "x86_64-apple-darwin",
        "codex-darwin-arm64": "aarch64-apple-darwin",
      }[name];
      const modules = "node/lib/node_modules/@openai";
      const vendor = `${modules}/codex/node_modules/@openai/${name}/vendor/${target}`;
      yield* write(`${modules}/codex/bin/codex.js`, "#!/usr/bin/env node\n", 0o755);
      yield* write(`${vendor}/bin/codex`, "program", 0o755);
      yield* write(`${vendor}/codex-package.json`, "{}");
      const script = path.join(home, modules, "codex/bin/codex.js");
      const program = path.join(home, vendor, "bin/codex");
      const found = { command: program, read: [path.join(home, vendor)] };
      const codex = (directory: string) =>
        start(`${path.join(home, directory)}:/usr/bin:/bin`).pipe(
          Effect.flatMap((tools) => tools.codex),
        );

      yield* fs.makeDirectory(path.join(home, "npm"));
      yield* fs.symlink(script, path.join(home, "npm/codex"));
      expect(yield* codex("npm")).toEqual(found);

      yield* write("volta/volta-shim", "#!/bin/sh\nexit 9\n", 0o755);
      yield* write(
        "volta/volta",
        `#!/bin/sh\ntest "$*" = "which codex" && echo "${script}"\n`,
        0o755,
      );
      yield* fs.symlink("volta-shim", path.join(home, "volta/codex"));
      expect(yield* codex("volta")).toEqual(found);

      yield* write("bin/mise", `#!/bin/sh\ntest "$*" = "which codex" && echo "${script}"\n`, 0o755);
      yield* fs.makeDirectory(path.join(home, "shims"));
      yield* fs.symlink("../bin/mise", path.join(home, "shims/codex"));
      expect(yield* codex("shims")).toEqual(found);

      yield* write(".codex/releases/1/bin/codex", "program", 0o755);
      yield* write(".codex/releases/1/codex-package.json", "{}");
      yield* fs.makeDirectory(path.join(home, "local"));
      yield* fs.symlink(
        path.join(home, ".codex/releases/1/bin/codex"),
        path.join(home, "local/codex"),
      );
      expect(yield* codex("local")).toEqual({
        command: path.join(home, ".codex/releases/1/bin/codex"),
        read: [path.join(home, ".codex/releases/1")],
      });
    }),
  ),
);

it.live.skipIf(noSandbox)(
  "gives a check the project's packages only while the lockfile is the same",
  () =>
    provide(
      Effect.gen(function* () {
        const { fs, path, runner, home, write, start } = yield* makeHome;
        const project = path.join(home, "project");
        const checkout = path.join(home, "checkout");
        for (const root of ["project", "checkout"]) {
          yield* write(`${root}/package.json`, "{}");
          yield* write(`${root}/packages/one/package.json`, "{}");
          yield* write(`${root}/pnpm-lock.yaml`, "lock 1");
        }
        for (const args of [
          ["init", "-q"],
          ["add", "."],
        ]) {
          expect((yield* runner.run({ command: "git", args, cwd: checkout })).code).toBe(0);
        }
        yield* write("project/node_modules/answer/index.js", "module.exports = 7;");
        yield* write("project/node_modules/.vite/old", "");
        yield* write("project/packages/one/node_modules/local/index.js", "module.exports = 8;");
        yield* fs.writeFileString(
          path.join(checkout, "packages/one/check.cjs"),
          `const fs = require("node:fs");
           let fixed = false;
           try { fs.writeFileSync(require.resolve("answer"), "changed"); } catch { fixed = true; }
           fs.writeFileSync(__dirname + "/../../node_modules/.vite/new", "");
           console.log(require("answer") + require("local"), fixed);`,
        );
        const tools = yield* start(path.dirname(process.execPath));
        const dependencies = yield* tools.dependencies(project, checkout);
        const node = yield* tools.node;
        const result = yield* runner.run({
          ...trialCommand(
            platform === "darwin" ? "darwin" : "linux",
            {
              kind: "judge",
              cwd: checkout,
              home,
              temp: checkout,
              writable: true,
              tools: node,
              dependencies,
            },
            ["node", "packages/one/check.cjs"],
          ),
          cwd: checkout,
        });
        expect(result.stderr).toBe("");
        // The Mac gets a clone, so a write there succeeds and stays in the checkout.
        expect(result.stdout.trim()).toBe(`15 ${platform === "linux"}`);
        expect(yield* fs.readFileString(path.join(project, "node_modules/answer/index.js"))).toBe(
          "module.exports = 7;",
        );
        expect(yield* fs.exists(path.join(project, "node_modules/.vite/new"))).toBe(false);

        yield* write("checkout/pnpm-lock.yaml", "lock 0");
        expect(yield* tools.dependencies(project, checkout)).toBeUndefined();
        yield* fs.remove(path.join(project, "node_modules"), { recursive: true });
        expect(yield* tools.dependencies(project, checkout)).toEqual([]);
      }),
    ),
);
