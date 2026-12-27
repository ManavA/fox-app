import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { makeCodexFoxSkills } from "./codexFoxSkills.ts";

it.effect("adds Fox skills once, takes them away again, and repeats a request that timed out", () =>
  Effect.gen(function* () {
    const sent: Array<ReadonlyArray<string>> = [];
    let hangs = true;
    const offer = makeCodexFoxSkills((roots) =>
      Effect.suspend(() => {
        sent.push(roots);
        return hangs ? Effect.never : Effect.void;
      }),
    );
    yield* offer([]);
    expect(sent).toEqual([]);
    const first = yield* offer(["/skills"]).pipe(Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    yield* Fiber.join(first);
    hangs = false;
    yield* offer(["/skills"]);
    yield* offer(["/skills"]);
    expect(sent).toEqual([["/skills"], ["/skills"]]);
    yield* offer([]);
    yield* offer([]);
    expect(sent.slice(2)).toEqual([[]]);
    yield* offer(["/skills", "/saved"]);
    yield* offer(["/skills", "/saved"]);
    expect(sent.slice(3)).toEqual([["/skills", "/saved"]]);
  }),
);
