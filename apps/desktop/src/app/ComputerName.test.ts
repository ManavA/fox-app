import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ComputerName from "./ComputerName.ts";

const name = (platform: NodeJS.Platform, answer: string) =>
  ComputerName.read.pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Hostname, "kitchen.local"),
    Effect.provideService(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(new TextEncoder().encode(answer)),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      ),
    ),
  );

it.effect("uses the name that the person gave the computer", () =>
  Effect.gen(function* () {
    assert.equal(yield* name("darwin", "Kitchen Mac\n"), "Kitchen Mac");
    assert.equal(yield* name("darwin", ""), "kitchen");
    assert.equal(yield* name("linux", "unused"), "kitchen");
    assert.equal(ComputerName.clientLabel("Kitchen Mac"), "Fox on Kitchen Mac");
    assert.equal(ComputerName.clientLabel(""), "Fox Desktop");
  }),
);
