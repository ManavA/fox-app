import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/** What the person calls this computer, or an empty text. */
export const ComputerName = Context.Reference<{ current: string }>(
  "@t3tools/desktop/app/ComputerName",
  { defaultValue: () => ({ current: "" }) },
);

/** Stored on other computers, so it stays English. */
export const clientLabel = (computer: string) =>
  computer === "" ? "Fox Desktop" : `Fox on ${computer}`;

export const read = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const host = (yield* HostProcess.Hostname).replace(/\..*$/u, "");
  if ((yield* HostProcess.Platform) !== "darwin") return host;
  return yield* spawner
    .spawn(ChildProcess.make("/usr/sbin/scutil", ["--get", "ComputerName"], { stderr: "ignore" }))
    .pipe(
      Effect.flatMap(({ stdout }) => Stream.mkString(Stream.decodeText(stdout))),
      Effect.scoped,
      Effect.timeout("2 seconds"),
      Effect.map((name) => name.trim() || host),
      Effect.orElseSucceed(() => host),
    );
});

/** Reads it in the background, because nothing of the start waits for it. */
export const layer = Layer.effect(
  ComputerName,
  Effect.gen(function* () {
    const name = { current: "" };
    yield* read.pipe(
      Effect.tap((found) => Effect.sync(() => void (name.current = found))),
      Effect.forkScoped,
    );
    return name;
  }),
);
