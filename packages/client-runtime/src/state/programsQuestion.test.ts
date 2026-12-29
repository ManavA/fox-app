import { assert, it } from "@effect/vitest";
import { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

import { gitCommandErrorDetail } from "../errors/git.ts";
import { askingToStopPrograms, setProgramsQuestion } from "./programsQuestion.ts";

const refusal = (programs: ReadonlyArray<string>) =>
  new GitCommandError({
    operation: "pull",
    command: "git checkout",
    cwd: "/repo",
    detail: "English detail",
    reason: "programs_running",
    programs,
  });

const pullWith = (programs: ReadonlyArray<string>, answer: boolean) =>
  Effect.gen(function* () {
    const asked: Array<ReadonlyArray<string>> = [];
    const sent: Array<unknown> = [];
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        setProgramsQuestion((named) => {
          asked.push(named);
          return Promise.resolve(answer);
        }),
      ),
      (dispose) => Effect.sync(dispose),
    );
    const pull = askingToStopPrograms((input: { cwd: string; stopPrograms?: boolean }) => {
      sent.push(input);
      return input.stopPrograms ? Effect.succeed("pulled") : Effect.fail(refusal(programs));
    });
    const result = yield* pull({ cwd: "/repo" }).pipe(
      Effect.catch((error) => Effect.succeed(gitCommandErrorDetail(error))),
    );
    return { asked, sent, result };
  }).pipe(Effect.scoped);

it.effect("stops the named programs only after the person agreed", () =>
  Effect.gen(function* () {
    const agreed = yield* pullWith(["python3 watch.py"], true);
    assert.deepEqual(agreed.asked, [["python3 watch.py"]]);
    assert.deepEqual(agreed.sent, [{ cwd: "/repo" }, { cwd: "/repo", stopPrograms: true }]);
    assert.equal(agreed.result, "pulled");

    const refused = yield* pullWith(["python3 watch.py"], false);
    assert.deepEqual(refused.sent, [{ cwd: "/repo" }]);
    assert.equal(
      refused.result,
      "These programs still run and can change this folder: python3 watch.py.",
    );
  }),
);

it.effect("does not offer to stop programs it cannot name", () =>
  Effect.gen(function* () {
    const { asked, result } = yield* pullWith([], true);
    assert.deepEqual(asked, []);
    assert.equal(result, "Fox cannot tell which programs of agents still run in this folder.");
  }),
);
