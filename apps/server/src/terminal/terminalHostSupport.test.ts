import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { terminalHostSupport } from "./terminalHostSupport.ts";

const FREE = "Name:\tfox\nNoNewPrivs:\t0\nSeccomp:\t0\nSeccomp_filters:\t0\n";

it.layer(NodeServices.layer)("terminalHostSupport", (it) => {
  it.effect.each([
    { platform: "linux", kernel: "6.5.0-generic", status: FREE, expected: "available" },
    { platform: "linux", kernel: "7.2.14-zen1", status: FREE, expected: "available" },
    { platform: "linux", kernel: "6.4.16", status: FREE, expected: "old-linux" },
    { platform: "linux", kernel: "5.15.0-91-generic", status: FREE, expected: "old-linux" },
    {
      platform: "linux",
      kernel: "6.8.0",
      status: FREE.replace("Privs:\t0", "Privs:\t1"),
      expected: "restricted",
    },
    {
      platform: "linux",
      kernel: "6.8.0",
      status: FREE.replace("Seccomp:\t0", "Seccomp:\t2"),
      expected: "restricted",
    },
    { platform: "darwin", kernel: "25.0.0", status: null, expected: "available" },
    { platform: "win32", kernel: "10.0.26100", status: null, expected: "windows" },
    { platform: "darwin", kernel: "25.0.0", status: null, installed: false, expected: "missing" },
  ] as const)("$platform $kernel is $expected", (host) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = yield* fs.makeTempDirectoryScoped({ prefix: "terminal-host-support-" });
      const binary = path.join(folder, "fox-terminal-host");
      const status = path.join(folder, "status");
      if (!("installed" in host)) yield* fs.writeFileString(binary, "");
      if (host.status !== null) yield* fs.writeFileString(status, host.status);
      const support = yield* terminalHostSupport({ candidates: [binary], status }).pipe(
        Effect.provideService(HostProcess.Platform, host.platform),
        Effect.provideService(HostProcess.KernelRelease, host.kernel),
      );
      assert.equal(support, host.expected);
    }).pipe(Effect.scoped),
  );
});
