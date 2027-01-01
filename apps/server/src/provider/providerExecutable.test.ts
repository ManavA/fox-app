import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveProviderExecutable } from "./providerExecutable.ts";

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "reports the configured executable and probes other installations on the provider PATH",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const bundled = path.join(root, "bundle", "codex");
      const local = path.join(root, "local", "codex");
      for (const [executable, version] of [
        [bundled, "1.0.0"],
        [local, "2.0.0"],
      ] as const) {
        yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
        yield* fs.writeFileString(executable, `#!/bin/sh\nprintf 'codex-cli %s\\n' '${version}'\n`);
        yield* fs.chmod(executable, 0o755);
      }
      const env = { PATH: [path.dirname(bundled), path.dirname(local)].join(":") };
      expect(
        yield* resolveProviderExecutable({
          command: "codex",
          defaultCommand: "codex",
          env,
          bundledPath: bundled,
        }),
      ).toEqual({
        path: bundled,
        source: "bundled",
        alternatives: [{ path: local, version: "2.0.0" }],
      });

      expect(
        yield* resolveProviderExecutable({
          command: local,
          defaultCommand: "codex",
          env,
          bundledPath: bundled,
        }),
      ).toEqual({
        path: local,
        source: "local",
        alternatives: [{ path: bundled, version: "1.0.0" }],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
