// oxlint-disable-next-line effecttsgo/node-builtin-import -- Watches for a detached daemon.
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it, vi } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as TestClock from "effect/testing/TestClock";

import { readFoxMemory } from "../fox/foxMemoryStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { refreshPathFromLoginShell } from "../os-jank.ts";
import * as ProcessRunner from "../processRunner.ts";
import { makeApplyDesktopShellEnvironmentSnapshot } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as Foxdb from "./Foxdb.ts";
import * as FoxdbInstall from "./FoxdbInstall.ts";
import * as FoxWorkspace from "./FoxWorkspace.ts";
import { exited, layerFoxWorkspace, projectId, statusJson } from "./FoxWorkspace.testkit.ts";

/** A stand-in for fox: prints its version, the store it was given and the store's state. */
const fakeFox = (version: string, store: string, build = "", mcpReady = true) => `#!/bin/sh
# ${build}
case "$0 $1 $2" in
  *"/foxd  ") echo "$FOXDB_HOME ${build}" > "$FOXDB_HOME/foxd.sock"; exit ;;
  *" daemon status") [ -e "$FOXDB_HOME/foxd.sock" ] && echo "foxd running at $FOXDB_HOME/foxd.sock" || echo "foxd not running"; exit ;;
  *" daemon stop") rm "$FOXDB_HOME/foxd.sock"; exit ;;
esac
case "$1" in
  --version) echo "fox ${version}" ;;
  status) echo '{"version":1,"fox_version":"${version}","indexed":false,"root":null,"store":${store},"daemon":{"running":false}}' ;;
  home) echo "$FOXDB_HOME" ;;
mcp) ${mcpReady ? `echo '{"result":{"tools":[{"name":"fox_find"}]}}'` : "exit 1"} ;;
esac
`;
const OLD_STORE = '{"schema":43,"migration_needed":true}';
const CURRENT_STORE = '{"schema":46,"migration_needed":false}';

const setup = Effect.fnUntraced(function* (options: {
  readonly installed?: string;
  readonly onPath?: string;
  readonly store?: string;
  readonly sandbox?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fox's install-" }));
  const place = Effect.fnUntraced(function* (directory: string, version: string, build?: string) {
    yield* fs.makeDirectory(directory, { recursive: true });
    for (const name of ["fox", "foxd"]) {
      const file = path.join(directory, name);
      yield* fs.writeFileString(file, fakeFox(version, options.store ?? OLD_STORE, build));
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
  if (options.sandbox) env.FOX_APP_SANDBOX = "1";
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
    place,
    /** Another Fox build with the same foxdb version, packaged in that year. */
    ship: Effect.fnUntraced(function* (build: string, year: number) {
      yield* place(bundle, "0.4.0", build);
      const packaged = Date.UTC(year, 0) / 1000;
      for (const name of ["fox", "foxd"]) {
        yield* fs.utimes(path.join(bundle, name), packaged, packaged);
      }
    }),
    prepare: run(FoxdbInstall.make({ stateDir, bundle })),
    /** As left by a person who asked for the build of an earlier Fox. */
    installOwn: run(
      FoxdbInstall.make({ stateDir, bundle }).pipe(Effect.flatMap(({ update }) => update)),
    ),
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

const services = Layer.provideMerge(ProcessRunner.layer, NodeServices.layer);

it.layer(services)("FoxdbInstall", (it) => {
  it.effect("runs the bundled foxdb where it is on a computer without one", () =>
    Effect.gen(function* () {
      const at = yield* setup({});
      const install = yield* at.prepare;

      expect(yield* install.current).toMatchObject({
        source: "bundled",
        store: "separate",
        version: "0.4.0",
        outdated: null,
      });
      expect(yield* at.active("--version")).toBe("fox 0.4.0");
      expect(yield* at.active("home")).toBe(at.path.join(at.stateDir, "foxdb/store"));
      // No copy, and nothing in the home directory.
      expect(yield* at.fs.exists(at.path.join(at.stateDir, "foxdb/app"))).toBe(false);
      expect(yield* at.fs.exists(at.path.join(at.root, "home"))).toBe(false);
    }),
  );

  it.effect("runs the signed bundle directly in the Store and repairs only its own store", () =>
    Effect.gen(function* () {
      const at = yield* setup({ sandbox: true, installed: "0.6.0", onPath: "0.7.0" });
      const install = yield* at.prepare;
      expect(yield* install.current).toMatchObject({
        source: "bundled",
        store: "separate",
        version: "0.4.0",
      });
      expect(yield* at.run(Foxdb.findExecutable("fox"))).toBe(at.path.join(at.bundle, "fox"));
      expect(yield* at.run(Foxdb.findExecutable("foxd"))).toBe(at.path.join(at.bundle, "foxd"));
      expect(yield* at.active("home")).toBe(at.path.join(at.stateDir, "foxdb/store"));

      yield* install.update;
      expect(yield* at.active("--version")).toBe("fox 0.4.0");
      expect(yield* at.fs.readFileString(at.path.join(at.home, "bin/fox"))).toContain("fox 0.6.0");
      expect(yield* at.fs.readFileString(at.path.join(at.other, "fox"))).toContain("fox 0.7.0");

      yield* at.fs.writeFileString(
        at.path.join(at.bundle, "fox"),
        fakeFox("0.4.0", CURRENT_STORE, "", false),
      );
      const result = yield* Effect.result(install.update);
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.message).toBe("The bundled FoxDB did not answer the tool check.");
      }
    }),
  );

  it.effect("runs a copy when the app is an AppImage, whose files vanish when it quits", () =>
    Effect.gen(function* () {
      const at = yield* setup({});
      at.env.APPIMAGE = "/somewhere/Fox.AppImage";
      yield* at.prepare;
      yield* at.fs.remove(at.bundle, { recursive: true });

      expect(yield* at.active("--version")).toBe("fox 0.4.0");
    }),
  );

  it.effect("uses the person's store when only the program is missing", () =>
    Effect.gen(function* () {
      const at = yield* setup({ store: CURRENT_STORE });
      const install = yield* at.prepare;

      expect(yield* install.current).toMatchObject({ source: "bundled", store: "shared" });
      expect(yield* at.fs.exists(at.home)).toBe(false);
    }),
  );

  it.effect("installs foxdb for other tools on request", () =>
    Effect.gen(function* () {
      const at = yield* setup({});
      const install = yield* at.prepare;
      yield* at.run(install.update);

      expect(yield* install.current).toMatchObject({
        source: "installed",
        store: "separate",
        version: "0.4.0",
        outdated: null,
      });
      expect(yield* at.fs.readFileString(at.path.join(at.home, "skill/SKILL.md"))).toBe(
        "bundled skill",
      );
      // Nothing but foxdb's own folder changed in the home directory.
      expect(yield* at.fs.readDirectory(at.path.join(at.root, "home"))).toEqual([".foxdb"]);
    }),
  );

  it.effect("waits for the drive that foxdb's folder is on, then turns foxdb on", () =>
    Effect.gen(function* () {
      const at = yield* setup({ store: CURRENT_STORE });
      const target = at.path.join(at.root, "disk/foxdb");
      yield* at.fs.makeDirectory(at.path.dirname(at.home), { recursive: true });
      yield* at.fs.symlink(target, at.home);

      const install = yield* at.prepare;
      expect(yield* install.current).toMatchObject({
        source: "none",
        store: "shared",
        version: null,
        outdated: null,
        missingFolder: { folder: target, drive: null },
      });
      yield* Effect.flip(install.update);
      expect(yield* at.fs.exists(at.path.join(at.root, "disk"))).toBe(false);
      expect(yield* at.fs.readLink(at.home)).toBe(target);

      yield* at.fs.makeDirectory(target, { recursive: true });
      expect(yield* install.current).toMatchObject({ source: "bundled", version: "0.4.0" });
      expect(yield* at.active("--version")).toBe("fox 0.4.0");

      yield* at.fs.rename(at.path.join(at.root, "disk"), at.path.join(at.root, "unplugged"));
      expect((yield* install.current).missingFolder).toEqual({ folder: target, drive: null });
      yield* at.fs.rename(at.path.join(at.root, "unplugged"), at.path.join(at.root, "disk"));
      expect(yield* install.current).toMatchObject({ source: "bundled", version: "0.4.0" });
    }),
  );

  it.effect("turns foxdb on when the drive comes back, without anyone asking", () =>
    Effect.gen(function* () {
      const at = yield* setup({});
      const target = at.path.join(at.root, "disk/foxdb");
      yield* at.fs.makeDirectory(at.path.dirname(at.home), { recursive: true });
      yield* at.fs.symlink(target, at.home);
      yield* at.prepare;
      yield* at.fs.makeDirectory(target, { recursive: true });

      yield* TestClock.adjust("5 seconds");
      yield* at.fs
        .exists(at.path.join(at.stateDir, "foxdb/bin/fox"))
        .pipe(
          Effect.repeat({ until: (done) => done, schedule: Schedule.spaced("20 millis") }),
          TestClock.withLive,
          Effect.timeout("10 seconds"),
        );
    }),
  );

  it.effect("leaves an older foxdb alone and keeps away from its store", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.3.0" });
      const before = yield* at.fs.readFileString(at.path.join(at.home, "bin/fox"));
      const install = yield* at.prepare;

      expect(yield* install.current).toMatchObject({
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

  it.effect("keeps private memory when a current shared store appears", () =>
    Effect.gen(function* () {
      const at = yield* setup({});
      const separate = at.path.join(at.stateDir, "foxdb/store");
      const first = yield* at.prepare;
      expect(yield* first.current).toMatchObject({ store: "separate" });
      yield* at.fs.writeFileString(at.path.join(separate, "fox.db"), "unreadable store");
      yield* at.place(at.path.join(at.home, "bin"), "0.4.0");
      const restarted = yield* at.prepare;
      expect(yield* restarted.current).toMatchObject({ store: "separate" });
      expect(yield* at.active("home")).toBe(separate);
      expect(at.env.FOXDB_HOME).toBe(separate);
    }),
  );

  it.effect.each(["separate", "shared"] as const)(
    "uses the %s home in server services and wrappers",
    (mode) =>
      Effect.gen(function* () {
        const at = yield* setup(mode === "shared" ? { store: CURRENT_STORE } : {});
        const store = mode === "shared" ? at.home : at.path.join(at.stateDir, "foxdb/store");
        const homes: Array<string | undefined> = [];
        const run: ProcessRunner.ProcessRunner["Service"]["run"] = (input) =>
          Effect.sync(() => {
            homes.push(input.env?.FOXDB_HOME);
            expect(input.args[0]).toBe("status");
            return exited(statusJson(at.root));
          });
        const installRunner = yield* ProcessRunner.ProcessRunner;
        const installResolver = yield* SpawnExecutableResolution;
        const foxdb = Foxdb.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              ProjectStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
              Layer.succeed(ProcessRunner.ProcessRunner, { run }),
              Layer.succeed(HostProcess.Environment, at.env),
              Layer.succeed(HostProcess.HomeDirectory, at.path.join(at.root, "home")),
            ),
          ),
        );
        // These services can already exist when a disconnected store comes back.
        yield* Effect.gen(function* () {
          const workspace = yield* FoxWorkspace.FoxWorkspace;
          const foxdb = yield* Foxdb.Foxdb;
          const install = yield* at.prepare.pipe(
            Effect.provideService(ProcessRunner.ProcessRunner, installRunner),
            Effect.provideService(SpawnExecutableResolution, installResolver),
          );
          expect(yield* install.current).toMatchObject({ store: mode });
          expect(workspace.memoryStorePath).toBe(at.path.join(store, "fox.db"));
          expect(yield* workspace.inspect(at.root)).toMatchObject({ root: at.root });
          expect(yield* foxdb.probe(at.root, null)).toMatchObject({ projectIndex: "indexed" });
        }).pipe(
          Effect.provide(Layer.merge(layerFoxWorkspace(at.root, run, undefined, at.env), foxdb)),
        );
        expect(homes).toEqual([store, store]);
        const active = at.path.join(at.stateDir, "foxdb/bin");
        const runner = yield* ProcessRunner.ProcessRunner;
        const result = yield* runner.run({
          command: at.path.join(active, "fox"),
          args: ["home"],
          cwd: at.root,
          env: { FOXDB_HOME: at.path.join(at.stateDir, "foxdb") },
        });
        expect(result.stdout.trim()).toBe(store);
        yield* at.fs.makeDirectory(store, { recursive: true });
        yield* runner.run({
          command: at.path.join(active, "foxd"),
          args: [],
          cwd: at.root,
          env: { FOXDB_HOME: at.path.join(at.stateDir, "foxdb") },
        });
        expect(yield* at.fs.readFileString(at.path.join(store, "foxd.sock"))).toContain(store);
      }),
  );

  const realFox = process.env.FOXDB_TEST_BINARY;
  for (const contents of ["populated", "empty"] as const) {
    it.effect.skipIf(!realFox)(`restarts with a real ${contents} private store`, () =>
      Effect.gen(function* () {
        const at = yield* setup({});
        const runner = yield* ProcessRunner.ProcessRunner;
        const separate = at.path.join(at.stateDir, "foxdb/store");
        const workspace = at.path.join(at.root, "project");
        const bundled = at.path.join(at.bundle, "fox");
        yield* at.fs.remove(bundled);
        yield* at.fs.symlink(realFox!, bundled);
        yield* at.fs.makeDirectory(workspace);
        yield* at.fs.writeFileString(at.path.join(workspace, "README.md"), "# Test project");
        const runFox = Effect.fnUntraced(function* (
          command: string,
          store: string,
          args: ReadonlyArray<string>,
          stdin?: string,
        ) {
          const result = yield* runner.run({
            command,
            args,
            cwd: workspace,
            env: {
              HOME: at.path.join(at.root, "home"),
              PATH: at.env.PATH,
              FOXDB_HOME: store,
              FOXDB_NO_GLOBAL: "1",
              FOXDB_NO_DAEMON: "1",
            },
            ...(stdin === undefined ? {} : { stdin }),
            timeout: "10 seconds",
          });
          expect(result.code, result.stderr).toBe(0);
          return result.stdout;
        });
        const first = yield* at.prepare;
        expect(yield* first.current).toMatchObject({ store: "separate" });
        const wrapper = at.path.join(at.stateDir, "foxdb/bin/fox");
        const notesToSave = ["first", "second", "third", "fourth"];
        if (contents === "populated") {
          yield* runFox(wrapper, at.home, ["index", ".", "--no-global"]);
          const requests = notesToSave.map((note, id) =>
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              method: "tools/call",
              params: {
                name: "fox_memory",
                arguments: { op: "note", kind: "fact", text: `Keep the ${note} test note` },
              },
            }),
          );
          yield* runFox(
            wrapper,
            at.path.join(at.stateDir, "foxdb"),
            ["mcp"],
            requests.join("\n") + "\n",
          );
        } else {
          yield* runFox(wrapper, at.home, ["index", "optimize"]);
          yield* at.fs.makeDirectory(at.path.join(separate, "locks"), { recursive: true });
          yield* at.fs.writeFileString(at.path.join(separate, "foxd.sock"), "stale socket");
        }
        expect(yield* at.fs.exists(at.path.join(at.home, "fox.db"))).toBe(false);
        yield* runFox(bundled, at.home, ["index", "optimize"]);

        const restarted = yield* at.prepare;
        const populated = contents === "populated";
        const store = populated ? separate : at.home;
        expect(yield* restarted.current).toMatchObject({
          store: populated ? "separate" : "shared",
        });
        expect(at.env.FOXDB_HOME).toBe(store);
        const status = yield* runFox(wrapper, at.home, [
          "status",
          "--workspace",
          workspace,
          "--read-only",
          "--json",
        ]);
        expect(JSON.parse(status)).toMatchObject({
          indexed: populated,
          store: { path: at.path.join(store, "fox.db") },
        });
        const notes = readFoxMemory(at.path.join(store, "fox.db"), workspace, {
          projectId,
          view: "memory",
        });
        expect(notes.entries.map(({ body }) => body).sort()).toEqual(
          populated ? notesToSave.map((note) => `Keep the ${note} test note`).sort() : [],
        );
        expect(yield* at.fs.exists(at.path.join(at.stateDir, "foxdb/fox.db"))).toBe(false);
      }),
    );
  }

  it.effect("shares the store when the older foxdb has already the same format", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.3.0", store: CURRENT_STORE });
      const install = yield* at.prepare;

      expect(yield* install.current).toMatchObject({ source: "bundled", store: "shared" });
      at.env.FOXDB_HOME = at.home;
      expect(yield* at.active("home")).toBe(at.home);
    }),
  );

  it.effect(
    "updates the older foxdb on request, keeps its files and shares on restart when empty",
    () =>
      Effect.gen(function* () {
        const at = yield* setup({ installed: "0.3.0" });
        yield* at.fs.makeDirectory(at.path.join(at.home, "skill"));
        yield* at.fs.writeFileString(at.path.join(at.home, "skill/SKILL.md"), "old skill");
        const install = yield* at.prepare;
        const { backup } = yield* at.run(install.update);
        assert(backup !== undefined);

        expect(yield* at.fs.readFileString(at.path.join(backup, "fox"))).toContain("fox 0.3.0");
        expect(yield* at.fs.readFileString(at.path.join(backup, "foxd"))).toContain("fox 0.3.0");
        expect(yield* at.fs.readFileString(at.path.join(backup, "SKILL.md"))).toBe("old skill");
        expect(yield* at.fs.readFileString(at.path.join(at.home, "bin/fox"))).toContain(
          "fox 0.4.0",
        );
        expect(yield* install.current).toMatchObject({
          source: "installed",
          store: "separate",
          version: "0.4.0",
          outdated: null,
        });
        expect(yield* (yield* at.prepare).current).toMatchObject({ store: "shared" });
        expect(yield* at.active("home")).toBe(at.home);
      }),
  );

  it.effect.each(["0.4.0", "0.10.0"])("keeps an installed foxdb %s", (version) =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: version });
      const install = yield* at.prepare;

      expect(yield* install.current).toMatchObject({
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

  it.effect("replaces its own copy with a later build of the same version", () =>
    Effect.gen(function* () {
      const at = yield* setup({ store: CURRENT_STORE });
      yield* at.installOwn;
      const fox = at.path.join(at.home, "bin/fox");
      yield* at.fs.writeFileString(at.path.join(at.home, "fox.db"), "the store");
      const first = yield* at.fs.readFileString(fox);

      yield* at.ship("second", 2100);
      const install = yield* at.prepare;
      expect(yield* install.current).toMatchObject({
        source: "installed",
        store: "shared",
        version: "0.4.0",
        outdated: null,
      });
      expect(yield* at.fs.readFileString(fox)).toContain("# second");
      const [backup] = yield* at.fs.readDirectory(at.path.join(at.home, "backup"));
      expect(yield* at.fs.readFileString(at.path.join(at.home, "backup", backup!, "fox"))).toBe(
        first,
      );
      expect(yield* at.fs.readFileString(at.path.join(at.home, "fox.db"))).toBe("the store");

      // An older Fox opened later does not take the newer build away.
      yield* at.ship("before second", 2099);
      expect(yield* (yield* at.prepare).current).not.toHaveProperty("otherBuild");
      expect(yield* at.fs.readFileString(fox)).toContain("# second");
    }),
  );

  it.effect("keeps a copy that the person changed, also with the same version", () =>
    Effect.gen(function* () {
      const at = yield* setup({ store: CURRENT_STORE });
      yield* at.installOwn;
      const bin = at.path.join(at.home, "bin");
      yield* at.place(bin, "0.4.0", "my own");
      yield* at.ship("second", 2100);
      const install = yield* at.prepare;

      expect(yield* install.current).toMatchObject({ source: "installed", otherBuild: true });
      expect(yield* at.fs.readFileString(at.path.join(bin, "fox"))).toContain("# my own");
      expect(yield* at.fs.readFileString(at.path.join(bin, "foxd"))).toContain("# my own");
      expect(yield* at.fs.exists(at.path.join(at.home, "backup"))).toBe(false);
    }),
  );

  it.effect("offers its later build for a copy it has no record of, then keeps it current", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.4.0", store: CURRENT_STORE });
      const fox = at.path.join(at.home, "bin/fox");
      yield* at.ship("second", 2100);
      const install = yield* at.prepare;
      expect(yield* install.current).toMatchObject({ outdated: null, otherBuild: true });
      expect(yield* at.fs.readFileString(fox)).not.toContain("# second");

      const { backup } = yield* at.run(install.update);
      assert(backup !== undefined);
      expect(yield* at.fs.exists(at.path.join(backup, "fox"))).toBe(true);
      expect(yield* at.fs.readFileString(fox)).toContain("# second");
      expect(yield* install.current).not.toHaveProperty("otherBuild");

      yield* at.ship("third", 2101);
      yield* at.prepare;
      expect(yield* at.fs.readFileString(fox)).toContain("# third");
    }),
  );

  it.effect("keeps only the two newest backups that it made itself", () =>
    Effect.gen(function* () {
      const at = yield* setup({ store: CURRENT_STORE });
      yield* at.installOwn;
      const backups = at.path.join(at.home, "backup");
      for (const name of ["mine", "1969-01-01T00-00-00-000Z"]) {
        yield* at.place(at.path.join(backups, name), "0.4.0", "theirs");
      }
      const made: Array<string> = [];
      for (const year of [2100, 2101, 2102, 2103]) {
        yield* TestClock.adjust("1 hour");
        const before = yield* at.fs.readDirectory(backups);
        yield* at.ship(`build ${year}`, year);
        yield* at.prepare;
        const after = yield* at.fs.readDirectory(backups);
        made.push(...after.filter((name) => !before.includes(name)));
        // Something the person put into a backup keeps it.
        if (year === 2100) {
          yield* at.fs.writeFileString(at.path.join(backups, made[0]!, "note.txt"), "keep");
        }
      }

      expect(made).toHaveLength(4);
      expect((yield* at.fs.readDirectory(backups)).toSorted()).toEqual(
        ["1969-01-01T00-00-00-000Z", "mine", made[0]!, made[2]!, made[3]!].toSorted(),
      );
    }),
  );

  it.effect("never deletes the backup of a foxdb that the person installed", () =>
    Effect.gen(function* () {
      const at = yield* setup({ store: CURRENT_STORE });
      yield* at.place(at.path.join(at.home, "bin"), "0.4.0", "my build");
      yield* at.place(at.other, "0.3.0", "my other build");
      yield* at.ship("build 2100", 2100);
      const { backup } = yield* at.run((yield* at.prepare).update);
      assert(backup !== undefined);
      // A backup marked by the first version of this check, which did not compare the files.
      const early = at.path.join(at.home, "backup/1969-01-01T00-00-00-000Z");
      yield* at.place(early, "0.4.0", "my first build");
      yield* at.fs.writeFileString(at.path.join(early, "made-by-fox-app"), "");
      for (const year of [2101, 2102, 2103, 2104]) {
        yield* TestClock.adjust("1 hour");
        yield* at.ship(`build ${year}`, year);
        yield* at.prepare;
      }

      expect(yield* at.fs.readFileString(at.path.join(backup, "fox"))).toContain("# my build");
      expect(yield* at.fs.readFileString(at.path.join(backup, "other", at.other, "fox"))).toContain(
        "# my other build",
      );
      expect(yield* at.fs.exists(early)).toBe(true);
      expect(yield* at.fs.readDirectory(at.path.dirname(backup))).toHaveLength(4);

      // The usual folder holds Fox's own files, but the other one does not.
      yield* at.place(at.other, "0.3.0", "my third build");
      yield* TestClock.adjust("1 hour");
      yield* at.ship("build 2105", 2105);
      const install = yield* at.prepare;
      const { backup: mixed } = yield* at.run(install.update);
      assert(mixed !== undefined);
      for (const year of [2106, 2107, 2108]) {
        yield* TestClock.adjust("1 hour");
        yield* at.ship(`build ${year}`, year);
        yield* at.prepare;
      }
      expect(yield* at.fs.readFileString(at.path.join(mixed, "other", at.other, "fox"))).toContain(
        "# my third build",
      );
    }),
  );

  it.effect(
    "leaves nothing behind when a replacement fails, and keeps a backup that is needed",
    () =>
      Effect.gen(function* () {
        const at = yield* setup({ store: CURRENT_STORE });
        yield* at.installOwn;
        const bin = at.path.join(at.home, "bin");
        const backups = at.path.join(at.home, "backup");
        const fox = yield* at.fs.readFileString(at.path.join(bin, "fox"));
        const attempts = [
          // No new file can be written.
          bin,
          at.path.join(at.home, "skill"),
          // The backup itself fails, after the new files were written.
          backups,
        ];
        yield* at.fs.makeDirectory(backups);
        yield* at.ship("second", 2100);
        for (const closed of attempts) {
          yield* TestClock.adjust("1 hour");
          yield* at.fs.chmod(closed, 0o555);
          const install = yield* at.prepare;
          expect(yield* install.current).toMatchObject({ otherBuild: true });
          yield* Effect.flip(at.run(install.update));
          yield* at.fs.chmod(closed, 0o755);
          expect(yield* at.fs.readFileString(at.path.join(bin, "fox"))).toBe(fox);
          expect(yield* at.fs.readDirectory(backups)).toEqual([]);
          const left = yield* at.fs.readDirectory(at.home, { recursive: true });
          expect(left.filter((name) => name.endsWith(".new"))).toEqual([]);
        }

        // A folder in the record's place fails the last step, when the programs are replaced already.
        const record = at.path.join(at.home, "fox-app.json");
        yield* at.fs.remove(record);
        yield* at.fs.makeDirectory(record);
        yield* Effect.flip(at.run((yield* at.prepare).update));
        const [kept] = yield* at.fs.readDirectory(backups);
        expect(yield* at.fs.readFileString(at.path.join(backups, kept!, "fox"))).toBe(fox);
      }),
  );

  it.effect("does not offer a build older than the installed files", () =>
    Effect.gen(function* () {
      const at = yield* setup({ installed: "0.4.0", store: CURRENT_STORE });
      yield* at.ship("old", 2001);
      expect(yield* (yield* at.prepare).current).not.toHaveProperty("otherBuild");
    }),
  );

  it.effect("asks first when the new build would upgrade the store under another copy", () =>
    Effect.gen(function* () {
      const at = yield* setup({ store: OLD_STORE });
      yield* at.installOwn;
      yield* at.place(at.other, "0.3.0");
      yield* at.ship("second", 2100);
      const install = yield* at.prepare;

      expect(yield* install.current).toMatchObject({ otherBuild: true });
      const fox = at.path.join(at.home, "bin/fox");
      expect(yield* at.fs.readFileString(fox)).not.toContain("# second");
      yield* at.run(install.update);
      expect(yield* at.fs.readFileString(fox)).toContain("# second");
      expect(yield* at.fs.readFileString(at.path.join(at.other, "fox"))).toContain("# second");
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

it.live("restarts a running foxd with the new build, and starts none by itself", () =>
  Effect.gen(function* () {
    const at = yield* setup({ store: CURRENT_STORE });
    yield* at.installOwn;
    const socket = at.path.join(at.home, "foxd.sock");
    yield* at.ship("second", 2100);
    yield* at.prepare;
    expect(yield* at.fs.exists(socket)).toBe(false);

    yield* at.fs.writeFileString(socket, "old daemon");
    yield* at.ship("third", 2101);
    yield* at.prepare;
    yield* Effect.promise(() =>
      vi.waitFor(
        () => expect(NodeFS.readFileSync(socket, "utf8").trim()).toBe(`${at.home} third`),
        10_000,
      ),
    );
  }).pipe(Effect.provide(services)),
);
