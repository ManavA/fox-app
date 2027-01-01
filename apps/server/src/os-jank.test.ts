import * as NodeNet from "node:net";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  CommandAvailability,
  PosixCliDirectoryExists,
  PosixProbeTimeoutError,
  WindowsShellEnvironment,
} from "@t3tools/shared/shell";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  fixPath,
  PosixAccountShell,
  PosixShellProbe,
  refreshWindowsPath,
  resolveBaseDir,
} from "./os-jank.ts";

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "keeps the event loop free while the login shell runs",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      const node = yield* HostProcess.ExecutablePath;
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => NodeNet.createServer((socket) => socket.end("answer"))),
        (server) => Effect.sync(() => server.close()),
      );
      yield* Effect.callback<void>((resume) => {
        server.listen(0, "127.0.0.1", () => resume(Effect.void));
      });
      const { port } = server.address() as NodeNet.AddressInfo;
      const shell = `${directory}/login-shell`;
      // The shell finishes only after this process answers it, which a blocking probe prevents.
      yield* fileSystem.writeFileString(
        shell,
        `#!/bin/sh
"${node}" -e 'require("node:net").connect(${port}, "127.0.0.1").resume()' || exit 1
PATH="/opt/tools/bin:$PATH"
export PATH
eval "$2"
`,
        { mode: 0o755 },
      );
      const env: NodeJS.ProcessEnv = { HOME: "/home/user", SHELL: shell, PATH: "/usr/bin" };

      yield* fixPath().pipe(Effect.provideService(HostProcess.Environment, env));

      assert.equal(env.PATH?.split(":")[0], "/opt/tools/bin");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("hydrates PATH when the desktop handoff is absent", () =>
  Effect.gen(function* () {
    let calls = 0;
    const env: NodeJS.ProcessEnv = { HOME: "/home/user", SHELL: "/bin/bash", PATH: "/usr/bin" };

    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(PosixCliDirectoryExists, () => false),
      Effect.provideService(PosixShellProbe, () => {
        calls += 1;
        return Effect.succeed(
          "__T3CODE_ENV_PATH_START__\n/opt/tools/bin\n__T3CODE_ENV_PATH_END__\n",
        );
      }),
      Effect.provide(NodeServices.layer),
    );

    assert.equal(calls, 1);
    assert.equal(env.PATH, "/opt/tools/bin:/usr/bin");
  }),
);

it.effect("keeps existing CLI dirs after inherited and probed PATH", () =>
  Effect.gen(function* () {
    const home = "/home/user";
    const cases = [
      {
        localBin: true,
        inherited: (home: string) =>
          `${home}/.nvm/bin:/usr/local/bin:/usr/bin:/opt/homebrew/bin:/usr/bin`,
        probe: "",
        expected: (home: string) =>
          `${home}/.nvm/bin:/usr/local/bin:/usr/bin:/opt/homebrew/bin:${home}/.local/bin`,
      },
      {
        localBin: false,
        inherited: () => "/usr/local/bin:/opt/homebrew/bin:/usr/bin",
        probe: "",
        expected: () => "/usr/local/bin:/opt/homebrew/bin:/usr/bin",
      },
      {
        localBin: true,
        inherited: () => "/usr/bin",
        probe: "__T3CODE_ENV_PATH_START__\n/opt/tools/bin\n__T3CODE_ENV_PATH_END__\n",
        expected: (home: string) => `/opt/tools/bin:/usr/bin:/opt/homebrew/bin:${home}/.local/bin`,
      },
    ];

    for (const testCase of cases) {
      const cliDirectories = ["/opt/homebrew/bin", "/usr/local/bin"];
      if (testCase.localBin) cliDirectories.push(`${home}/.local/bin`);
      const env: NodeJS.ProcessEnv = {
        HOME: home,
        SHELL: "/bin/zsh",
        PATH: testCase.inherited(home),
      };

      yield* fixPath().pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, env),
        Effect.provideService(PosixCliDirectoryExists, (directory) =>
          cliDirectories.includes(directory),
        ),
        Effect.provideService(PosixShellProbe, () => Effect.succeed(testCase.probe)),
      );

      assert.equal(env.PATH, testCase.expected(home));
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("waits longer for a login shell that times out at startup", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { HOME: "/home/user", SHELL: "/bin/zsh", PATH: "/usr/bin" };

    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(PosixCliDirectoryExists, () => false),
      Effect.provideService(PosixShellProbe, (file, _args, timeout) =>
        // This profile takes 8 seconds while the machine is under load.
        Duration.toSeconds(timeout) < 8
          ? Effect.fail(new PosixProbeTimeoutError({ file }))
          : Effect.succeed("__T3CODE_ENV_PATH_START__\n/opt/tools/bin\n__T3CODE_ENV_PATH_END__\n"),
      ),
      Effect.provide(NodeServices.layer),
    );

    assert.equal(env.PATH, "/opt/tools/bin:/usr/bin");
  }),
);

it.effect("finds common local agent directories from desktop PATH", () =>
  Effect.gen(function* () {
    const home = "/home/user";
    const localDirs = [
      ".local/bin",
      ".npm-global/bin",
      ".bun/bin",
      ".local/share/mise/shims",
      ".volta/bin",
    ];
    const cliDirectories = localDirs.map((directory) => `${home}/${directory}`);
    const brewBin = "/home/linuxbrew/.linuxbrew/bin";
    const env = {
      HOME: home,
      SHELL: "/bin/sh",
      PATH: "/usr/bin:/usr/local/bin",
    };
    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(
        PosixCliDirectoryExists,
        (directory) => directory === brewBin || cliDirectories.includes(directory),
      ),
      Effect.provideService(PosixShellProbe, () =>
        Effect.succeed("__T3CODE_ENV_PATH_START__\n/usr/bin\n__T3CODE_ENV_PATH_END__\n"),
      ),
    );
    assert.deepEqual(env.PATH.split(":"), [
      "/usr/bin",
      "/usr/local/bin",
      brewBin,
      ...cliDirectories,
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

// WSL launches the server without SHELL; terminals must still open the account's shell.
it.effect("fills a missing SHELL from the account shell but keeps an explicit one", () =>
  Effect.gen(function* () {
    const missing: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    const explicit: NodeJS.ProcessEnv = { SHELL: "/bin/bash", PATH: "/usr/bin" };
    const probedShells: string[] = [];

    for (const env of [missing, explicit]) {
      yield* fixPath().pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, env),
        Effect.provideService(PosixAccountShell, () => "/bin/zsh"),
        Effect.provideService(PosixShellProbe, (file) => {
          probedShells.push(file);
          return Effect.succeed(
            "__T3CODE_ENV_PATH_START__\n/opt/tools/bin\n__T3CODE_ENV_PATH_END__\n",
          );
        }),
        Effect.provide(NodeServices.layer),
      );
    }

    assert.equal(missing.SHELL, "/bin/zsh");
    assert.equal(explicit.SHELL, "/bin/bash");
    assert.deepEqual(probedShells, ["/bin/zsh", "/bin/bash"]);
  }),
);

it.effect("leaves SHELL unset when the account shell is a disabled login", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    yield* fixPath({ shellEnvironmentPrepared: true }).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(PosixAccountShell, () => "/usr/sbin/nologin"),
      Effect.provide(NodeServices.layer),
    );

    assert.equal(env.SHELL, undefined);
  }),
);

it.effect("replaces a Path-spelled Windows PATH instead of adding a second key", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { Path: "C:\\Windows" };

    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(WindowsShellEnvironment, () => Effect.succeed({ PATH: "C:\\Tools" })),
      Effect.provideService(CommandAvailability, () => Effect.succeed(true)),
      Effect.provide(NodeServices.layer),
    );

    assert.deepEqual(env, { PATH: "C:\\Tools;C:\\Windows" });
  }),
);

it.effect("adds a directory an installer wrote to the registry after launch", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { Path: "C:\\Tools;C:\\Windows" };
    const installed = "C:\\Users\\me\\AppData\\Local\\cursor-agent";

    yield* refreshWindowsPath().pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(WindowsShellEnvironment, () =>
        Effect.succeed({ PATH: `C:\\Windows;${installed}` }),
      ),
    );

    assert.deepEqual(env, { PATH: `C:\\Tools;C:\\Windows;${installed}` });
  }),
);

it.effect("keeps Fox's data apart from T3 Code's unless a home is named", () =>
  Effect.gen(function* () {
    assert.equal(yield* resolveBaseDir(undefined), "/home/me/.fox");
    assert.equal(yield* resolveBaseDir("~/.t3"), "/home/me/.t3");
  }).pipe(
    Effect.provideService(HostProcess.HomeDirectory, "/home/me"),
    Effect.provide(NodeServices.layer),
  ),
);
