import { assert, it } from "@effect/vitest";
import type { AgentProgram, AgentProgramsAnswer } from "@t3tools/contracts/agentPrograms";
import { GitCommandError } from "@t3tools/contracts/git";
import { mSource } from "gt-i18n";
import * as Effect from "effect/Effect";

import { gitCommandErrorDetail, programsQuestionText } from "../errors/git.ts";
import { askingToStopPrograms, setProgramsQuestion } from "./programsQuestion.ts";

const watch: AgentProgram = {
  pid: 7,
  startedAt: "1",
  name: "python3 watch.py",
  command: "/usr/bin/python3 watch.py --all",
  chat: "Shop",
  since: "2026-01-01T00:00:00.000Z",
};

const refusal = (programs: ReadonlyArray<AgentProgram>) =>
  new GitCommandError({
    operation: "pull",
    command: "git checkout",
    cwd: "/repo",
    detail: "English detail",
    reason: "programs_running",
    programs,
  });

/** Pulls while each attempt is refused for the next of `lists`; the person gives `answers`. */
const pullWith = (
  lists: ReadonlyArray<ReadonlyArray<AgentProgram>>,
  answers: ReadonlyArray<boolean>,
) =>
  Effect.gen(function* () {
    const asked: Array<ReadonlyArray<AgentProgram>> = [];
    const sent: Array<unknown> = [];
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        setProgramsQuestion((named) => {
          asked.push(named);
          return Promise.resolve(answers[asked.length - 1] === true);
        }),
      ),
      (dispose) => Effect.sync(dispose),
    );
    const pull = askingToStopPrograms((input: { programsAnswer?: AgentProgramsAnswer }) => {
      const programs = lists[sent.length];
      sent.push(input.programsAnswer);
      return programs === undefined ? Effect.succeed("pulled") : Effect.fail(refusal(programs));
    });
    const result = yield* pull({}).pipe(
      Effect.catch((error) => Effect.succeed(gitCommandErrorDetail(error))),
    );
    return { asked, sent, result };
  }).pipe(Effect.scoped);

const stopWatch = { stop: [{ pid: 7, startedAt: "1" }] };

it.effect("sends exactly the programs the person saw, and asks again for new ones", () =>
  Effect.gen(function* () {
    const other = { ...watch, pid: 8 };
    const agreed = yield* pullWith([[watch], [other]], [true, true]);
    assert.deepEqual(agreed.asked, [[watch], [other]]);
    assert.deepEqual(agreed.sent, [undefined, stopWatch, { stop: [{ pid: 8, startedAt: "1" }] }]);
    assert.equal(agreed.result, "pulled");

    const refused = yield* pullWith([[watch], [other]], [true, false]);
    assert.deepEqual(refused.sent, [undefined, stopWatch]);
    assert.match(String(refused.result), /python3 watch\.py/);
  }),
);

it.effect("offers to continue when Fox cannot look", () =>
  Effect.gen(function* () {
    const { sent, result } = yield* pullWith([[]], [true]);
    assert.deepEqual(sent, [undefined, { withoutLook: true }]);
    assert.equal(result, "pulled");
  }),
);

it("shows every program with its command and chat in a system dialog", () => {
  const programs = Array.from({ length: 12 }, (_, pid) => ({
    ...watch,
    pid,
    name: `watch ${pid}`,
  }));
  const { message } = programsQuestionText(programs, mSource);
  for (const { name } of programs)
    assert.include(message, `${name}\n${watch.command}\nChat “Shop”`);
});
