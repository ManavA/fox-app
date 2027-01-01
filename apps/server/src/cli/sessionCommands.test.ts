import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { refreshPathFromLoginShell } from "../os-jank.ts";
import * as ProcessRunner from "../processRunner.ts";
import { resolveHostCliCommand } from "./invocation.ts";
import { installSessionCommands } from "./sessionCommands.ts";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fox's session-" }));
  const stateDir = path.join(root, "userdata");
  const place = Effect.fnUntraced(function* (file: string, says: string) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, `#!/bin/sh\necho "${says} $*"\n`);
    yield* fs.chmod(file, 0o755);
  });
  const launcher = path.join(root, "engine", "bin", "fox-app");
  yield* place(launcher, "Fox");
  yield* fs.writeFileString(
    launcher,
    '#!/bin/sh\nprintf "Fox %s (%s via %s)\\n" "$*" "$T3CODE_HOME" "$T3CODE_CLI_PATH"\n',
  );
  yield* place(path.join(root, "t3code/t3"), "T3 Code");
  const oldBin = path.join(root, ".local", "bin");
  yield* place(path.join(oldBin, "fox-app"), "Older Fox");
  for (const command of ["codex", "node", "rg"]) {
    yield* place(path.join(oldBin, command), "User " + command);
    yield* place(path.join(path.dirname(launcher), command), "Bundled " + command);
  }
  return { fs, path, root, stateDir, launcher, oldBin, t3Code: path.join(root, "t3code") };
});

const provide =
  (env: NodeJS.ProcessEnv, platform: NodeJS.Platform = "linux") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(HostProcess.IsExecutable, false),
    );

it.layer(Layer.provideMerge(ProcessRunner.layer, NodeServices.layer))("session commands", (it) => {
  it.effect("runs Fox as fox-app and t3 inside Fox, with T3 Code's t3 on PATH too", () =>
    Effect.gen(function* () {
      const at = yield* setup;
      const env: NodeJS.ProcessEnv = {
        PATH: `${at.oldBin}:${at.t3Code}:/usr/bin:/bin`,
        SHELL: "/bin/sh",
        T3CODE_HOME: "/wrong-fox-home",
        T3CODE_CLI_PATH: at.launcher,
      };
      const run = (name: string) =>
        Effect.gen(function* () {
          const runner = yield* ProcessRunner.ProcessRunner;
          const result = yield* runner.run({
            command: "/bin/sh",
            args: ["-c", `${name} "a b"`],
            cwd: at.root,
            env,
          });
          return result.stdout.trim();
        });
      yield* installSessionCommands(at.stateDir, at.root).pipe(provide(env));
      const currentFox = `Fox a b (${at.root} via ${at.launcher})`;
      expect(yield* run("t3")).toBe(currentFox);
      expect(yield* run("fox-app")).toBe(currentFox);
      for (const command of ["codex", "node", "rg"]) {
        expect(yield* run(command)).toBe(`User ${command} a b`);
      }
      expect(yield* at.fs.readDirectory(at.t3Code)).toEqual(["t3"]);

      // A later read of the login shell's PATH keeps the session commands first.
      yield* refreshPathFromLoginShell().pipe(provide(env));
      expect(yield* run("fox-app")).toBe(currentFox);
    }),
  );

  it.effect("suggests the full launcher when only Fox's own terminals have fox-app", () =>
    Effect.gen(function* () {
      const at = yield* setup;
      const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", T3CODE_CLI_PATH: at.launcher };
      yield* installSessionCommands(at.stateDir, at.root).pipe(provide(env));
      const suggested = yield* resolveHostCliCommand("pair").pipe(provide(env));
      expect(suggested.command).toContain("/bin/fox-app' pair");
    }),
  );

  it.effect("writes command scripts on Windows", () =>
    Effect.gen(function* () {
      const at = yield* setup;
      const env: NodeJS.ProcessEnv = { PATH: "C:\\Windows", T3CODE_CLI_PATH: at.launcher };
      yield* installSessionCommands(at.stateDir, at.root).pipe(provide(env, "win32"));
      const directory = at.path.join(at.stateDir, "fox-session-bin");
      expect(env.PATH).toBe(`${directory};C:\\Windows`);
      expect(yield* at.fs.readFileString(at.path.join(directory, "t3.cmd"))).toContain(
        `"${at.launcher}" %*`,
      );
    }),
  );

  it.effect("leaves PATH alone when the server has no launcher", () =>
    Effect.gen(function* () {
      const at = yield* setup;
      const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
      yield* installSessionCommands(at.stateDir, at.root).pipe(provide(env));
      expect(env.PATH).toBe("/usr/bin");
      expect(yield* at.fs.exists(at.stateDir)).toBe(false);
    }),
  );
});
