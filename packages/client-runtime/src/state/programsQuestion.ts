import type { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

import { programsRunning } from "../errors/git.ts";

type Ask = (programs: ReadonlyArray<string>) => Promise<boolean>;

let ask: Ask | undefined;

/** Each app sets how it asks whether the named programs may be stopped. Returns the undo. */
export const setProgramsQuestion = (question: Ask) => {
  ask = question;
  return () => {
    if (ask === question) ask = undefined;
  };
};

/** Runs a Git request, and once more with `stopPrograms` when the person agrees to stop programs. */
export const askingToStopPrograms =
  <Input extends { readonly stopPrograms?: boolean | undefined }, A, E, R>(
    run: (input: Input) => Effect.Effect<A, E | GitCommandError, R>,
  ) =>
  (input: Input): Effect.Effect<A, E | GitCommandError, R> =>
    run(input).pipe(
      Effect.catch((error) => {
        const programs = programsRunning(error);
        if (programs === null || programs.length === 0 || ask === undefined) {
          return Effect.fail(error);
        }
        const question = ask;
        return Effect.flatMap(
          Effect.promise(() => question(programs)),
          (agreed) => (agreed ? run({ ...input, stopPrograms: true }) : Effect.fail(error)),
        );
      }),
    );
