import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { run } from "./shell.ts";
import { prepareHome, scenarioMachineEnv, start } from "./start-app.ts";

const decodeJson = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// Writes where the real program would: the given store, else the one in the person's home.
const FOX = `#!/bin/sh
store="\${FOXDB_HOME:-$HOME/.foxdb}"
mkdir -p "$store"
echo "$*" >> "$store/calls"
exit 1
`;

it.live("keeps the server and its agents out of the FoxDB store of the person", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const node = yield* HostProcess.ExecutablePath;
    const { PATH = "" } = yield* HostProcess.Environment;
    const checkout = yield* path.fromFileUrl(new URL("../..", import.meta.url));
    const person = yield* fs.makeTempDirectoryScoped({ prefix: "foxdb-store-" });
    const home = path.join(person, "scenario");
    yield* prepareHome(home);
    const program = (name: string, text: string) =>
      fs.writeFileString(path.join(home, "bin", name), text, { mode: 0o755 });
    yield* program("fox", FOX);
    yield* program("foxd", FOX);
    const replay = path.join(checkout, "apps/server/scripts/dev-replay-agent.ts");
    yield* program("agent", `#!/bin/sh\nfox from-the-agent\nexec "${node}" "${replay}"\n`);
    const settingsFile = path.join(home, "userdata/settings.json");
    const settings = yield* fs.readFileString(settingsFile).pipe(Effect.flatMap(decodeJson));
    yield* fs.writeFileString(
      settingsFile,
      yield* encodeJson({
        ...settings,
        providerInstances: {
          ...(settings.providerInstances as object),
          devReplay: {
            driver: "acpRegistry",
            config: { source: "local", commandPath: path.join(home, "bin/agent") },
          },
        },
      }),
    );

    const env = {
      PATH: `${path.join(home, "bin")}:${PATH}`,
      HOME: person,
      T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
      ...scenarioMachineEnv(home),
    };
    const port = yield* (yield* NetService.NetService).reserveLoopbackPort();
    const serve = ["serve", "--host", "127.0.0.1", "--port", `${port}`, "--base-dir", home];
    const listening = yield* Deferred.make<void>();
    yield* start({
      cwd: checkout,
      command: node,
      args: ["apps/server/src/bin.ts", ...serve],
      env,
      onLine: (line) =>
        line.startsWith("Token:") ? Deferred.succeed(listening, undefined) : Effect.void,
    });
    yield* Deferred.await(listening);

    const cli = (...args: ReadonlyArray<string>) =>
      run(node, ["apps/server/src/bin.ts", ...args, "--base-dir", home], { cwd: checkout, env });
    const project = path.join(home, "demo");
    yield* run("git", ["init", "-q", "-b", "main", project]);
    yield* cli("project", "add", project);
    const chat = (model: string) =>
      cli(
        "thread",
        "start",
        project,
        "Start",
        "--provider",
        "devReplay",
        "--model",
        model,
        "--wait",
        "--json",
      );
    // Until the server has asked the agent for its models, it knows only the default one.
    yield* chat("default").pipe(Effect.catch(() => chat("showcase")));

    const calls = (yield* fs.readFileString(path.join(home, "foxdb/calls"))).trim().split("\n");
    expect(calls).toContain("from-the-agent");
    expect(calls.length).toBeGreaterThan(1);
    expect(yield* fs.exists(path.join(person, ".foxdb"))).toBe(false);
  }).pipe(Effect.scoped, Effect.provide([NodeServices.layer, NetService.layer])),
);
