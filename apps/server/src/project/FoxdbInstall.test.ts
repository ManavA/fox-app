import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { refreshPathFromLoginShell } from "../os-jank.ts";
import * as ProcessRunner from "../processRunner.ts";
import { makeApplyDesktopShellEnvironmentSnapshot } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as Foxdb from "./Foxdb.ts";
import * as FoxdbInstall from "./FoxdbInstall.ts";

/** A stand-in for fox: prints its version, the store it was given and the store's state. */
const fakeFox = (version: string, store: string) => `#!/bin/sh
case "$1" in
  --version) echo "fox ${version}" ;;
  status) echo '{"version":1,"fox_version":"${version}","indexed":false,"root":null,"store":${store},"daemon":{"running":false}}' ;;
  home) echo "$FOXDB_HOME" ;;
esac
`;
const OLD_STORE = '{"schema":43,"migration_needed":true}';
const CURRENT_STORE = '{"schema":46,"migration_needed":false}';

const setup = Effect.fnUntraced(function* (options: {
  readonly installed?: string;
  readonly onPath?: string;
  readonly store?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fox's install-" }));
  const place = Effect.fnUntraced(function* (directory: string, version: string) {
    yield* fs.makeDirectory(directory, { recursive: true });
    for (const name of ["fox", "foxd"]) {
      const file = path.join(directory, name);
      yield* fs.writeFileString(file, fakeFox(version, options.store ?? OLD_STORE));
      yield* fs.chmod(file, 0o755);
    }
  });
  const bundle = path.join(root, "app/foxdb");
  yield* place(bundle, "0.4.0");
  yield* fs.makeDirectory(path.join(bundle, "skill"));
  yield* fs.writeFileString(path.join(bundle, "skill/SKILL.md"), "bundled skill");
  const home = path.join(root, "home/.foxdb");
  if (options.installed) yield* place(path.join(home, "bin"), options.installed);
  const other = path.join(root, "other bin");
  if (options.onPath) yield* place(other, options.onPath);
  const env: NodeJS.ProcessEnv = { PATH: `${other}:/usr/bin:/bin` };
  const stateDir = path.join(root, "state");
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.HomeDirectory, path.join(root, "home")),
    );
  return {
    fs,
    path,
    root,
    bundle,
    home,
    other,
    env,
    stateDir,
    run,
    prepare: run(FoxdbInstall.make({ stateDir, bundle })),
    /** What agents, terminals and the server itself run as `fox`. */
    active: (...args: ReadonlyArray<string>) =>
      run(
        Effect.gen(function* () {
          const command = yield* Foxdb.findExecutable("fox");
          if (command === undefined) return undefined;
          const runner = yield* ProcessRunner.ProcessRunner;
          return (yield* runner.run({ command, args, cwd: root, env })).stdout.trim();
        }),
      ),
  };
});

it.layer(Layer.provideMerge(ProcessRunner.layer, NodeServices.layer))("FoxdbInstall", (it) => {
  it.effect("puts the bundled foxdb in place on a computer without one", () =>
    Effect.gen(function* () {
      const at = yield* setup({});
      const install = yield* at.prepare;

      expect(yield* install.current).toEqual({
        source: "installed",
        store: "shared",
        version: "0.4.0",
        outdated: null,
      });
      expect(yield* at.fs.readDirectory(at.path.join(at.home, "bin"))).toEqual(
        expect.arrayContaining(["fox", "foxd"]),
      );
      expect(yield* at.fs.readFileString(at.path.join(at.home, "skill/SKILL.md"))).toBe(
        "bundled skill",
      );
      expect(yield* at.active("--version")).toBe("fox 0.4.0");
      // Nothing but foxdb's own folder changed in the home directory.
      expect(yield* at.fs.readDirectory(at.path.join(at.root, "home"))).toEqual([".foxdb"]);
    }),
  );

  it.effect("leaves an older foxdb alone and keeps away from its store", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.3.0" });
      const before = yield* at.fs.readFileString(at.path.join(at.home, "bin/fox"));
      const install = yield* at.prepare;

      expect(yield* install.current).toEqual({
        source: "bundled",
        store: "separate",
        version: "0.4.0",
        outdated: "0.3.0",
      });
      expect(yield* at.fs.readFileString(at.path.join(at.home, "bin/fox"))).toBe(before);
      expect(yield* at.active("--version")).toBe("fox 0.4.0");
      // Whatever store the caller names, the bundled copy uses its own.
      at.env.FOXDB_HOME = at.home;
      expect(yield* at.active("home")).toBe(at.path.join(at.stateDir, "foxdb/store"));
    }),
  );

  it.effect("shares the store when the older foxdb has already the same format", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.3.0", store: CURRENT_STORE });
      const install = yield* at.prepare;

      expect(yield* install.current).toMatchObject({ source: "bundled", store: "shared" });
      at.env.FOXDB_HOME = at.home;
      expect(yield* at.active("home")).toBe(at.home);
    }),
  );

  it.effect("updates the older foxdb on request, keeps its files and joins its store", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.3.0" });
      yield* at.fs.makeDirectory(at.path.join(at.home, "skill"));
      yield* at.fs.writeFileString(at.path.join(at.home, "skill/SKILL.md"), "old skill");
      const install = yield* at.prepare;
      const { backup } = yield* at.run(install.update);

      expect(yield* at.fs.readFileString(at.path.join(backup, "fox"))).toContain("fox 0.3.0");
      expect(yield* at.fs.readFileString(at.path.join(backup, "foxd"))).toContain("fox 0.3.0");
      expect(yield* at.fs.readFileString(at.path.join(backup, "SKILL.md"))).toBe("old skill");
      expect(yield* at.fs.readFileString(at.path.join(at.home, "bin/fox"))).toContain("fox 0.4.0");
      expect(yield* install.current).toEqual({
        source: "installed",
        store: "shared",
        version: "0.4.0",
        outdated: null,
      });
      at.env.FOXDB_HOME = at.home;
      expect(yield* at.active("home")).toBe(at.home);
    }),
  );

  it.effect.each(["0.4.0", "0.10.0"])("keeps an installed foxdb %s", (version) =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: version });
      const install = yield* at.prepare;

      expect(yield* install.current).toEqual({
        source: "installed",
        store: "shared",
        version,
        outdated: null,
      });
      expect(yield* at.active("--version")).toBe(`fox ${version}`);
      expect(yield* at.fs.exists(at.path.join(at.stateDir, "foxdb/app"))).toBe(false);
    }),
  );

  it.effect("chooses the newest of several installed copies, also after a restart", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.5.0", onPath: "0.3.0" });
      yield* at.prepare;
      // A restarted server inherits the PATH that the first one extended.
      yield* at.prepare;

      expect(yield* at.active("--version")).toBe("fox 0.5.0");
    }),
  );

  it.effect("replaces links to an old copy, not the file they point to", () =>
    Effect.gen(function* () {
      const at = yield* setup({ onPath: "0.3.0" });
      yield* at.fs.makeDirectory(at.path.join(at.home, "bin"), { recursive: true });
      yield* at.fs.rename(at.other, at.path.join(at.root, "build"));
      yield* at.fs.symlink(at.path.join(at.root, "build/fox"), at.path.join(at.home, "bin/fox"));
      const install = yield* at.prepare;
      yield* at.run(install.update);

      expect(yield* at.fs.readFileString(at.path.join(at.root, "build/fox"))).toContain("0.3.0");
      expect(yield* at.fs.readFileString(at.path.join(at.home, "bin/fox"))).toContain("0.4.0");
    }),
  );

  it.effect("changes nothing when an old copy cannot be replaced", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.3.0", onPath: "0.3.0" });
      const install = yield* at.prepare;
      yield* at.fs.chmod(at.other, 0o555);
      const error = yield* Effect.flip(at.run(install.update));
      yield* at.fs.chmod(at.other, 0o755);

      expect(error.message).toContain(at.other);
      expect(yield* at.fs.readFileString(at.path.join(at.home, "bin/fox"))).toContain("fox 0.3.0");
      expect(yield* at.fs.exists(at.path.join(at.home, "backup"))).toBe(false);
    }),
  );

  it.effect("stays first on PATH when the desktop or a login shell sends another one", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.3.0" });
      yield* at.prepare;
      const oldFirst = `${at.home}/bin:/usr/bin:/bin`;
      const active = at.path.join(at.stateDir, "foxdb/bin");

      const platform = yield* HostProcess.Platform;
      yield* makeApplyDesktopShellEnvironmentSnapshot(
        at.env,
        platform,
      )({
        version: 1,
        type: "shellEnvironment",
        platform,
        discovered: true,
        environment: { PATH: oldFirst },
        profileKnown: true,
      });
      expect(at.env.PATH).toBe(`${active}:${oldFirst}`);
      expect(yield* at.active("--version")).toBe("fox 0.4.0");

      const shell = at.path.join(at.root, "zsh");
      yield* at.fs.writeFileString(shell, `#!/bin/sh\nPATH='${oldFirst}'\nexec /bin/sh -c "$2"\n`);
      yield* at.fs.chmod(shell, 0o755);
      at.env.SHELL = shell;
      yield* at.run(refreshPathFromLoginShell());
      expect(at.env.PATH?.split(":")[0]).toBe(active);
      expect(yield* at.active("--version")).toBe("fox 0.4.0");
    }),
  );
});
