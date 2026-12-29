import type { AgentProgram, AgentProgramsAnswer } from "@t3tools/contracts/agentPrograms";
import type { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

import { programsRunning } from "../errors/git.ts";

type Ask = (programs: ReadonlyArray<AgentProgram>) => Promise<boolean>;

let ask: Ask | undefined;

/** Each app sets how it shows the programs and asks to stop them. Returns the undo. */
export const setProgramsQuestion = (question: Ask) => {
  ask = question;
  return () => {
    if (ask === question) ask = undefined;
  };
};

/** What an agreement to a question about these programs says; an empty list means Fox cannot look. */
export const programsAnswerFor = (programs: ReadonlyArray<AgentProgram>): AgentProgramsAnswer =>
  programs.length === 0
    ? { withoutLook: true }
    : {
        stop: programs
          .flatMap((program) => [program, ...(program.launchers ?? [])])
          .map(({ pid, startedAt }) => ({ pid, startedAt })),
      };

/** Runs a Git request, and again each time the person agrees to stop the programs it names. */
export const askingToStopPrograms = <
  Input extends { readonly programsAnswer?: AgentProgramsAnswer | undefined },
  A,
  E,
  R,
>(
  run: (input: Input) => Effect.Effect<A, E | GitCommandError, R>,
) => {
  const attempt = (input: Input): Effect.Effect<A, E | GitCommandError, R> =>
    run(input).pipe(
      Effect.catch((error) => {
        const programs = programsRunning(error);
        if (programs === null || ask === undefined) return Effect.fail(error);
        const question = ask;
        return Effect.flatMap(
          Effect.promise(() => question(programs)),
          (agreed) =>
            agreed
              ? attempt({ ...input, programsAnswer: programsAnswerFor(programs) })
              : Effect.fail(error),
        );
      }),
    );
  return attempt;
};
