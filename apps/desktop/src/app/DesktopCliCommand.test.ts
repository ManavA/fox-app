// oxlint-disable-next-line effecttsgo/node-builtin-import -- runs the installed launcher like a terminal would.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const environmentFor = (
  path: Path.Path,
  input: { home: string; baseDir: string; platform?: NodeJS.Platform; isPackaged?: boolean },
) =>
  DesktopEnvironment.DesktopEnvironment.of({
    path,
    platform: input.platform ?? "linux",
    isPackaged: input.isPackaged ?? true,
    homeDirectory: input.home,
    baseDir: input.baseDir,
    stateDir: path.join(input.baseDir, "userdata"),
    desktopSettingsPath: path.join(input.baseDir, "userdata", "desktop-settings.json"),
    serverRoot: "/opt/T3 Code/resources/app.asar",
    appImagePath: Option.none(),
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

const commandIn = (
  input: {
    home: string;
    baseDir?: string;
    platform?: NodeJS.Platform;
    isPackaged?: boolean;
    env?: NodeJS.ProcessEnv;
    /** Turns WSL-only mode on for this distro. */
    wslOnly?: string;
    localEnvironmentEnabled?: boolean;
  },
  spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"],
  userPathStore?: DesktopCliCommand.WindowsUserPathStoreService,
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const baseDir = input.baseDir ?? path.join(input.home, ".t3");
    yield* fs.makeDirectory(path.join(baseDir, "userdata"), { recursive: true });
    const make = DesktopCliCommand.make.pipe(
      Effect.provideService(
        DesktopEnvironment.DesktopEnvironment,
        environmentFor(path, { ...input, baseDir }),
      ),
      Effect.provideService(HostProcess.Environment, input.env ?? { PATH: "", SHELL: "/bin/zsh" }),
      Effect.provideService(DesktopCliCommand.WindowsUserPathStore, userPathStore),
      Effect.provide(
        Layer.mergeAll(
          DesktopAppSettings.layerTest({
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            ...(input.wslOnly === undefined
              ? {}
              : { wslOnly: true, wslBackendEnabled: true, wslDistro: input.wslOnly }),
            localEnvironmentEnabled: input.localEnvironmentEnabled ?? true,
          }),
          DesktopWslEnvironment.layerTest({ isAvailable: true }),
        ),
      ),
    );
    return yield* spawner
      ? make.pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
      : make;
  });

/** `inherited` stands in for the app's own environment, which `extendEnv` passes on. */
const fakePowerShell = (initial: string, inherited: Record<string, string> = {}) => {
  const registry = {
    path: initial,
    failReads: false,
    failAfterWrite: false,
    failWrites: false,
    writes: 0,
  };
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      const { options } = command as unknown as {
        readonly options: { readonly env?: Record<string, string>; readonly extendEnv?: boolean };
      };
      const env = { ...(options.extendEnv ? inherited : {}), ...options.env };
      let exitCode = 0;
      let stdout = "";
      if (env.T3_SET === "1" && registry.failWrites) {
        exitCode = 1;
        registry.failReads = true;
      } else if (env.T3_SET === "1") {
        registry.path = env.T3_PATH ?? "";
        registry.writes += 1;
        if (registry.failAfterWrite) exitCode = 1;
      } else if (registry.failReads) {
        exitCode = 1;
      } else {
        stdout = Buffer.from(registry.path, "utf8").toString("base64");
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(exitCode),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { registry, spawner };
};

const hasPosixShell = NodeChildProcess.spawnSync("sh", ["-c", "true"]).status === 0;

it.layer(NodeServices.layer)("DesktopCliCommand", (it) => {
  it.effect("links the launcher onto PATH and removes only that link", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const command = yield* commandIn({ home, env });
      const link = path.join(home, ".local", "bin", "fox-app");

      expect(yield* command.state).toEqual({
        supported: true,
        installedPath: null,
        onPath: false,
        launcherPath: null,
      });
      yield* command.installOnFirstLaunch;
      expect((yield* command.state).installedPath).toBe(link);
      const installed = yield* command.install;
      expect(installed.installedPath).toBe(link);
      expect(installed.launcherPath).toBe(path.join(home, ".t3", "bin", "fox-app"));
      expect(installed.pathSetup).toEqual({ file: "~/.zshrc", added: false });
      expect(yield* fs.readLink(link)).toBe(path.join(home, ".t3", "bin", "fox-app"));
      expect((yield* command.install).installedPath).toBe(link);

      // Add to PATH appends one line, once, and keeps a final line with no newline intact.
      const zshrc = path.join(home, ".zshrc");
      yield* fs.writeFileString(zshrc, "# mine");
      // A folder already on PATH needs nothing.
      env.PATH = path.join(home, ".local", "bin");
      yield* command.addToPath;
      expect(yield* fs.readFileString(zshrc)).toBe("# mine");
      env.PATH = "";
      yield* Effect.all([command.addToPath, command.addToPath], { concurrency: "unbounded" });
      expect((yield* command.addToPath).pathSetup).toEqual({ file: "~/.zshrc", added: true });
      expect(yield* fs.readFileString(zshrc)).toBe(
        '# mine\n# Added by Fox\nexport PATH="$PATH:$HOME/.local/bin"\n',
      );

      expect((yield* command.uninstall).installedPath).toBeNull();
      expect(yield* fs.exists(link)).toBe(false);
      expect(yield* fs.exists(path.join(home, ".t3", "bin", "fox-app"))).toBe(true);
      // Removed stays removed: first launch never installs again.
      yield* command.installOnFirstLaunch;
      expect(yield* fs.exists(link)).toBe(false);

      // Also when first launch was put off (no shell PATH yet) and the user removed it meanwhile.
      const laterHome = yield* fs.makeTempDirectoryScoped();
      const later = yield* commandIn({ home: laterHome, env });
      yield* later.install;
      yield* later.uninstall;
      yield* later.installOnFirstLaunch;
      expect(yield* fs.exists(path.join(laterHome, ".local", "bin", "fox-app"))).toBe(false);

      // An app that ran before left its settings or launcher. Its user may have removed it or
      // chosen another, so first launch leaves it to Settings, where Install still works.
      for (const left of ["userdata/desktop-settings.json", "bin/t3", "bin/fox-app"]) {
        const upgradedHome = yield* fs.makeTempDirectoryScoped();
        const leftFile = path.join(upgradedHome, ".t3", left);
        yield* fs.makeDirectory(path.dirname(leftFile), { recursive: true });
        yield* fs.writeFileString(leftFile, `#!/bin/sh\n# ${DesktopCliShim.MARKER}\n`);
        const upgraded = yield* commandIn({ home: upgradedHome, env });
        yield* upgraded.installOnFirstLaunch;
        const upgradedLink = path.join(upgradedHome, ".local", "bin", "fox-app");
        expect(yield* fs.exists(upgradedLink)).toBe(false);
        expect((yield* upgraded.install).installedPath).toBe(upgradedLink);
      }
    }),
  );

  it.effect("never replaces or removes a fox-app it did not create", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const command = yield* commandIn({ home, env });
      const theirs = path.join(home, ".local", "bin", "fox-app");
      yield* fs.makeDirectory(path.dirname(theirs), { recursive: true });
      yield* fs.writeFileString(theirs, "someone's fox-app\n");
      yield* fs.makeDirectory(path.join(home, "bin"), { recursive: true });
      yield* fs.symlink(path.join(home, "gone"), path.join(home, "bin", "fox-app"));

      const error = yield* Effect.flip(command.install);
      expect(error.message).toContain("Another fox-app command is already in");
      yield* command.uninstall;
      expect(yield* fs.readFileString(theirs)).toBe("someone's fox-app\n");
      expect(yield* fs.readLink(path.join(home, "bin", "fox-app"))).toBe(path.join(home, "gone"));

      // A fresh install beside someone else's fox-app (even off PATH or a dangling link) adds no
      // second one in ~/bin.
      for (const dangling of [false, true]) {
        const besideHome = yield* fs.makeTempDirectoryScoped();
        const other = path.join(besideHome, ".local", "bin", "fox-app");
        yield* fs.makeDirectory(path.dirname(other), { recursive: true });
        yield* dangling
          ? fs.symlink(path.join(besideHome, "gone"), other)
          : fs.writeFileString(other, "someone's fox-app\n");
        yield* (yield* commandIn({ home: besideHome })).installOnFirstLaunch;
        expect(yield* fs.exists(path.join(besideHome, "bin", "fox-app"))).toBe(false);
      }

      const launcher = path.join(home, ".t3", "bin", "fox-app");
      yield* fs.writeFileString(launcher, "someone's fox-app\n");
      env.PATH = path.dirname(launcher);
      expect(yield* command.state).toMatchObject({ onPath: false, shadowedBy: launcher });
      expect((yield* Effect.flip(command.install)).message).toContain("Could not set up");
      yield* command.uninstall;
      expect(yield* fs.readFileString(launcher)).toBe("someone's fox-app\n");
    }),
  );

  it.effect("keeps Fox's old t3 while no fox-app of this Fox can take over", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      for (const blocked of ["foreign file", "another Fox"] as const) {
        const home = yield* fs.makeTempDirectoryScoped();
        const baseDir = path.join(home, ".fox");
        const bin = path.join(home, ".local", "bin");
        const oldLauncher = path.join(baseDir, "bin", "t3");
        const written = "#!/bin/sh\n# Written by Fox: runs the desktop app's bundled t3 CLI.\n";
        yield* fs.makeDirectory(path.dirname(oldLauncher), { recursive: true });
        yield* fs.makeDirectory(bin, { recursive: true });
        yield* fs.writeFileString(oldLauncher, written, { mode: 0o755 });
        yield* fs.symlink(oldLauncher, path.join(bin, "t3"));
        yield* fs.makeDirectory(path.join(home, ".t3/runtime/versions"), { recursive: true });
        if (blocked === "foreign file") {
          yield* fs.writeFileString(path.join(bin, "fox-app"), "someone's fox-app\n");
        } else {
          yield* fs.writeFileString(path.join(home, "other-fox"), written, { mode: 0o755 });
          yield* fs.symlink(path.join(home, "other-fox"), path.join(bin, "fox-app"));
        }
        const command = yield* commandIn({ home, baseDir, env: { PATH: bin, SHELL: "/bin/zsh" } });
        yield* command.installOnFirstLaunch;
        expect(yield* fs.readLink(path.join(bin, "t3"))).toBe(oldLauncher);

        yield* fs.remove(path.join(bin, "fox-app"));
        yield* command.installOnFirstLaunch;
        expect(yield* fs.exists(path.join(bin, "t3"))).toBe(false);
        expect(yield* fs.readLink(path.join(bin, "fox-app"))).toBe(
          path.join(baseDir, "bin", "fox-app"),
        );
      }
    }),
  );

  it.effect("installs fox-app beside T3 Code's t3 and leaves that t3 alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const bin = path.join(home, ".local", "bin");
      yield* fs.makeDirectory(bin, { recursive: true });
      yield* fs.writeFileString(path.join(bin, "t3"), "T3 Code\n", { mode: 0o755 });
      const command = yield* commandIn({
        home,
        baseDir: path.join(home, ".fox"),
        env: { PATH: bin, SHELL: "/bin/zsh" },
      });
      yield* command.installOnFirstLaunch;
      expect(yield* command.state).toMatchObject({
        installedPath: path.join(bin, "fox-app"),
        onPath: true,
      });
      yield* command.uninstall;
      expect(yield* fs.exists(path.join(bin, "fox-app"))).toBe(false);
      expect(yield* fs.readFileString(path.join(bin, "t3"))).toBe("T3 Code\n");
    }),
  );

  it.effect.each([
    ["keeps Fox's old t3 as an alias without T3 Code", undefined, true],
    ["gives up Fox's old t3 when T3 Code's launcher exists", ".t3/bin/t3", false],
    ["gives up Fox's old t3 when a T3 Code runtime exists", ".t3/runtime/versions/1.0.0/t3", false],
    ["gives up Fox's old t3 when another t3 is on PATH", "npm/bin/t3", false],
  ] as const)("%s", ([, t3Code, kept]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const baseDir = path.join(home, ".fox");
      const bin = path.join(home, ".local", "bin");
      const oldLauncher = path.join(baseDir, "bin", "t3");
      yield* fs.makeDirectory(path.dirname(oldLauncher), { recursive: true });
      yield* fs.makeDirectory(bin, { recursive: true });
      yield* fs.writeFileString(
        oldLauncher,
        "#!/bin/sh\n# Written by Fox: runs the desktop app's bundled t3 CLI.\n",
        { mode: 0o755 },
      );
      yield* fs.symlink(oldLauncher, path.join(bin, "t3"));
      if (t3Code !== undefined) {
        yield* fs.makeDirectory(path.dirname(path.join(home, t3Code)), { recursive: true });
        yield* fs.writeFileString(path.join(home, t3Code), "T3 Code\n", { mode: 0o755 });
      }
      const command = yield* commandIn({
        home,
        baseDir,
        env: { PATH: `${bin}:${path.join(home, "npm", "bin")}`, SHELL: "/bin/zsh" },
      });
      // Every later launch checks again: T3 Code can arrive after Fox.
      yield* fs.writeFileString(path.join(baseDir, "userdata", "cli-command-first-launch"), "");
      yield* command.installOnFirstLaunch;

      expect(yield* fs.readLink(path.join(bin, "fox-app"))).toBe(
        path.join(baseDir, "bin", "fox-app"),
      );
      expect(yield* fs.exists(path.join(bin, "t3"))).toBe(kept);
      if (kept) {
        expect(yield* fs.readFileString(oldLauncher)).toBe(
          yield* fs.readFileString(path.join(baseDir, "bin", "fox-app")),
        );
      }
      if (t3Code !== undefined) {
        expect(yield* fs.readFileString(path.join(home, t3Code))).toBe("T3 Code\n");
      }
      yield* command.uninstall;
      expect(yield* fs.exists(path.join(bin, "t3"))).toBe(false);
      expect(yield* fs.exists(path.join(bin, "fox-app"))).toBe(false);
    }),
  );

  it.effect.each([
    [false, true],
    [true, false],
  ] as const)("on Windows with T3 Code %s keeps the old t3.cmd: %s", ([t3Code, kept]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const baseDir = path.join(home, ".fox");
      const alias = path.join(baseDir, "bin", "t3.cmd");
      yield* fs.makeDirectory(path.dirname(alias), { recursive: true });
      yield* fs.writeFileString(
        alias,
        "@echo off\r\nrem Written by Fox: runs the desktop app's bundled t3 CLI.\r\n",
      );
      const theirs = path.join(home, ".t3", "bin", "t3.cmd");
      if (t3Code) {
        yield* fs.makeDirectory(path.dirname(theirs), { recursive: true });
        yield* fs.writeFileString(theirs, "T3 Code");
      }
      const { spawner } = fakePowerShell("C:\\Tools");
      const command = yield* commandIn({ home, baseDir, platform: "win32" }, spawner);
      yield* command.installOnFirstLaunch;
      expect(yield* fs.exists(alias)).toBe(kept);
      expect(yield* fs.exists(path.join(baseDir, "bin", "fox-app.cmd"))).toBe(true);
      if (t3Code) expect(yield* fs.readFileString(theirs)).toBe("T3 Code");
    }),
  );

  it.effect("leaves the Windows PATH alone when it cannot be read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const userPath = "C:\\Users\\Me\\npm;%USERPROFILE%\\tools";
      const { registry, spawner } = fakePowerShell(userPath);
      const command = yield* commandIn({ home, platform: "win32" }, spawner);

      registry.failReads = true;
      const error = yield* Effect.flip(command.install);
      expect(error.message).toContain("left unchanged");
      expect(registry).toMatchObject({ path: userPath, writes: 0 });

      registry.failReads = false;
      const launcherDir = DesktopCliShim.launcherPath(
        environmentFor(path, { home, baseDir: `${home}/.t3`, platform: "win32" }),
      ).replace(/[\\/]fox-app\.cmd$/, "");
      yield* command.install;
      expect(registry.path).toBe(`${userPath};${launcherDir}`);
      yield* command.uninstall;
      expect(registry.path).toBe(userPath);

      // A `;` in the folder would split it into two PATH entries, so nothing is written.
      const split = fakePowerShell(userPath);
      const semicolon = yield* commandIn(
        { home, baseDir: path.join(home, "T3;Home"), platform: "win32" },
        split.spawner,
      );
      expect((yield* Effect.flip(semicolon.install)).message).toContain('has a ";"');
      expect(split.registry).toMatchObject({ path: userPath, writes: 0 });

      // An inherited T3_SET=1 never turns a read into a write of the whole PATH.
      const inherited = fakePowerShell(userPath, { T3_SET: "1", T3_PATH: "C:\\other" });
      const reader = yield* commandIn({ home, platform: "win32" }, inherited.spawner);
      yield* reader.install;
      expect(inherited.registry).toMatchObject({ path: `${userPath};${launcherDir}`, writes: 1 });
    }),
  );

  it.effect("uses the native user PATH store and falls back to PowerShell when it fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const launcherDir = DesktopCliShim.launcherPath(
        environmentFor(path, { home, baseDir: `${home}/.t3`, platform: "win32" }),
      ).replace(/[\\/]fox-app\.cmd$/, "");
      const native = { path: "C:\\Tools", fail: false };
      const store: DesktopCliCommand.WindowsUserPathStoreService = {
        read: async () => {
          if (native.fail) throw new Error("native read failed");
          return native.path;
        },
        write: async (value) => {
          if (native.fail) throw new Error("native write failed");
          native.path = value;
        },
      };
      const noSpawn = ChildProcessSpawner.make(() =>
        Effect.die("PowerShell should not be spawned when the native store works"),
      );
      const command = yield* commandIn({ home, platform: "win32" }, noSpawn, store);
      yield* command.install;
      expect(native.path).toBe(`C:\\Tools;${launcherDir}`);
      yield* command.uninstall;
      expect(native.path).toBe("C:\\Tools");

      native.fail = true;
      const { registry, spawner } = fakePowerShell("C:\\Tools");
      yield* (yield* commandIn({ home, platform: "win32" }, spawner, store)).install;
      expect(registry).toMatchObject({ path: `C:\\Tools;${launcherDir}`, writes: 1 });
    }),
  );

  it.effect("round-trips an unexpanded user PATH through the Win32 registry", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "win32") return;
      // A throwaway HKCU subkey, never the real HKCU\Environment.
      const subKey = `Software\\T3CodeCliPathTest_${yield* Random.nextIntBetween(0, 0xffffff)}`;
      const koffi = yield* Effect.promise(() => import("koffi"));
      const deleteKey = koffi
        .load("advapi32.dll")
        .func("__stdcall", "RegDeleteKeyW", "int32", ["intptr_t", "str16"]);
      yield* Effect.addFinalizer(() => Effect.sync(() => deleteKey(-0x7fffffff, subKey)));
      const store = DesktopCliCommand.makeWindowsUserPathStore(() => import("koffi"), subKey);
      expect(yield* Effect.promise(() => store.read())).toBe("");
      yield* Effect.promise(() => store.write("C:\\Alpha;%USERPROFILE%\\Beta"));
      expect(yield* Effect.promise(() => store.read())).toBe("C:\\Alpha;%USERPROFILE%\\Beta");
    }),
  );
  it.effect.skipIf(!hasPosixShell)(
    "in WSL-only mode installs the command in the distro, where it follows the backend's runtime",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const linuxHome = yield* fs.makeTempDirectoryScoped();
        const aliasDir = `${linuxHome}/alias`;
        const distroPath = `${aliasDir}:${linuxHome}/.local/bin:/usr/bin:/bin`;
        const distroEnv = { HOME: linuxHome, PATH: distroPath, WSL_DISTRO_NAME: "Ubuntu" };
        for (const profile of [".profile", ".zprofile"]) {
          yield* fs.writeFileString(path.join(linuxHome, profile), "echo 'Welcome to Ubuntu'\n");
        }
        // Stands in for wsl.exe: the script runs in a real shell, and nothing else may be spawned.
        const real = yield* ChildProcessSpawner.ChildProcessSpawner;
        const wslArgs: Array<ReadonlyArray<unknown>> = [];
        const spawner = ChildProcessSpawner.make((command) => {
          const { command: file, args, options } = command as ChildProcess.StandardCommand;
          if (file !== "wsl.exe") return Effect.die(`spawned ${file}`);
          wslArgs.push(args);
          return real.spawn(
            ChildProcess.make("sh", ["-s"], { ...options, env: distroEnv, extendEnv: false }),
          );
        });
        const command = yield* commandIn({ home, platform: "win32", wslOnly: "Ubuntu" }, spawner);
        const installed = `${linuxHome}/.local/bin/fox-app`;
        const runCommand = () =>
          NodeChildProcess.spawnSync(installed, ["--version"], {
            env: distroEnv,
            encoding: "utf8",
          });

        expect(yield* command.state).toEqual({
          supported: true,
          installedPath: null,
          onPath: false,
          launcherPath: null,
          wslDistro: "Ubuntu",
        });
        expect(yield* command.install).toMatchObject({ installedPath: installed, onPath: true });
        expect(wslArgs[0]).toEqual(["-d", "Ubuntu", "--exec", "sh", "-s"]);
        expect(runCommand()).toMatchObject({ status: 127 });

        // A link to the launcher earlier on PATH is the launcher, not another fox-app.
        yield* fs.makeDirectory(aliasDir);
        yield* fs.symlink(installed, `${aliasDir}/fox-app`);
        expect(yield* command.state).toMatchObject({ installedPath: installed, onPath: true });
        expect(yield* command.install).toMatchObject({ installedPath: installed, onPath: true });
        yield* fs.remove(aliasDir, { recursive: true });

        // Each app version stages a new runtime and prunes old ones; the backend moves `current`.
        const runtimes = path.join(linuxHome, ".fox", "wsl-runtime");
        for (const id of ["sha256-old", "sha256-new"]) {
          yield* fs.makeDirectory(path.join(runtimes, id), { recursive: true });
          yield* fs.writeFileString(
            path.join(runtimes, id, "t3"),
            `#!/bin/sh\necho "$0 $* via $T3CODE_CLI_PATH"\n`,
            { mode: 0o755 },
          );
          yield* fs.remove(path.join(runtimes, "current")).pipe(Effect.ignore);
          yield* fs.symlink(id, path.join(runtimes, "current"));
        }
        yield* fs.remove(path.join(runtimes, "sha256-old"), { recursive: true });
        // Pruning spares a runtime only while a process names its real folder.
        expect(runCommand().stdout).toBe(
          `${path.join(yield* fs.realPath(runtimes), "sha256-new", "t3")} --version via ${installed}\n`,
        );

        // An older Fox wrote `t3`. It stays until T3 Code is in the distro.
        const oldAlias = `${linuxHome}/.local/bin/t3`;
        const oldText = "#!/bin/sh\n# Written by Fox: runs the desktop app's bundled t3 CLI.\n";
        yield* fs.writeFileString(oldAlias, oldText, { mode: 0o755 });
        yield* command.install;
        expect(yield* fs.exists(oldAlias)).toBe(true);
        yield* fs.makeDirectory(`${linuxHome}/.t3/runtime/versions`, { recursive: true });
        // Another fox-app in both folders leaves no room for Fox's, so its old name stays.
        yield* fs.remove(installed);
        for (const file of [installed, `${linuxHome}/bin/fox-app`]) {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          yield* fs.writeFileString(file, "someone's fox-app\n");
        }
        yield* Effect.flip(command.install);
        expect(yield* fs.exists(oldAlias)).toBe(true);
        yield* fs.remove(installed);
        yield* fs.remove(`${linuxHome}/bin/fox-app`);
        yield* command.install;
        expect(yield* fs.exists(oldAlias)).toBe(false);
        yield* fs.writeFileString(oldAlias, "T3 Code\n", { mode: 0o755 });
        yield* command.install;

        const theirs = path.join(linuxHome, "bin", "fox-app");
        yield* fs.makeDirectory(path.dirname(theirs), { recursive: true });
        yield* fs.writeFileString(theirs, "someone's fox-app\n");
        expect(yield* command.uninstall).toMatchObject({ installedPath: null, onPath: false });
        expect(yield* fs.exists(installed)).toBe(false);
        expect(yield* fs.readFileString(oldAlias)).toBe("T3 Code\n");
        expect(yield* fs.readFileString(theirs)).toBe("someone's fox-app\n");
        // The launcher the Windows command uses is never written in WSL-only mode.
        expect(yield* fs.exists(path.join(home, ".t3", "bin", "fox-app.cmd"))).toBe(false);
      }),
  );
  it.effect.skipIf(!hasPosixShell)(
    "in WSL-only mode keeps the Windows launcher when WSL is off or does not answer",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const launcher = path.join(home, ".t3", "bin", "fox-app.cmd");
        yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
        yield* fs.writeFileString(launcher, "");
        // A distro that fails to start prints nothing.
        const real = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawned: Array<string> = [];
        const spawner = ChildProcessSpawner.make((command) => {
          spawned.push((command as ChildProcess.StandardCommand).command);
          return real.spawn(ChildProcess.make("sh", ["-c", "exit 1"]));
        });

        const failing = yield* commandIn({ home, platform: "win32", wslOnly: "Ubuntu" }, spawner);
        expect(yield* failing.state).toEqual({
          supported: false,
          installedPath: null,
          onPath: false,
          launcherPath: launcher,
        });
        expect(spawned).toEqual(["wsl.exe"]);

        // With the local environment off the app runs remote-only and manages the Windows command.
        const remoteOnly = yield* commandIn(
          { home, platform: "win32", wslOnly: "Ubuntu", localEnvironmentEnabled: false },
          spawner,
        );
        expect(yield* remoteOnly.state).toMatchObject({ supported: true, launcherPath: launcher });
        expect(spawned).toEqual(["wsl.exe"]);
      }),
  );
});
