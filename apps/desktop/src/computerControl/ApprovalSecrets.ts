import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { ApprovalName, ApprovalSecrets } from "./ComputerApproval.ts";

const NOT_KEPT = 3;

/**
 * One-time secrets in the macOS keychain. The helper makes and reads them, so macOS asks the person
 * before another program reads one. It asks for Touch ID or the password by itself before it makes
 * one for Super agent mode; what this process says cannot skip that.
 */
export const make = Effect.fn("desktop.approvalSecrets.make")(function* (helper: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = Effect.fnUntraced(function* (
    action: "renew" | "matches" | "remove",
    name: ApprovalName,
    input: string,
  ) {
    const handle = yield* spawner.spawn(
      // On stdin, because every program can list the arguments of another one.
      ChildProcess.make(helper, ["--approval", action, name], {
        stdin: Stream.encodeText(Stream.make(input)),
        stderr: "ignore",
      }),
    );
    const output = yield* Stream.mkString(Stream.decodeText(handle.stdout));
    return { code: Number(yield* handle.exitCode), output: output.trim() };
  }, Effect.scoped);
  const quick = (action: "matches" | "remove", name: ApprovalName, input = "") =>
    run(action, name, input).pipe(
      Effect.map(({ code }) => code === 0),
      Effect.timeout("10 seconds"),
      Effect.catch((error) =>
        Effect.as(Effect.logWarning(`The keychain step "${action}" failed`, error), false),
      ),
    );
  return {
    renew: (name, reason) =>
      run("renew", name, reason).pipe(
        Effect.map(({ code, output }) => {
          if (code === 0 && output !== "") return { agreed: true, secret: output };
          return { agreed: code === NOT_KEPT, secret: undefined };
        }),
        Effect.timeout("3 minutes"),
        Effect.catch((error) =>
          Effect.as(Effect.logWarning("Could not ask macOS who is there", error), {
            agreed: false,
            secret: undefined,
          }),
        ),
      ),
    matches: (name, secret) => quick("matches", name, secret),
    remove: (name) => quick("remove", name),
  } satisfies ApprovalSecrets;
});
