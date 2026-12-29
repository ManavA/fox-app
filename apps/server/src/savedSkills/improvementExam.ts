import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ProcessRunner } from "../processRunner.ts";
import { trialCommand } from "./improvementSandbox.ts";

export const examTestPath = /(?:^|\/)[\w.-]+\.(?:test|spec)\.(?:js|cjs|mjs)$/u;
export const safePath = /^[\w-][\w./-]*$/u;
export const protectedPath =
  /(?:^|\/)(?:tests?|specs?|fixtures|__tests__|__fixtures__)(?:\/|$)|\.(?:test|spec|config)\.[^/]+$/u;

export const examGit = Effect.fn("SkillImprovement.examGit")(function* (
  runner: ProcessRunner["Service"],
  platform: "linux" | "darwin",
  cwd: string,
  args: readonly string[],
  maxOutputBytes = 65_536,
) {
  const result = yield* runner
    .run({
      ...trialCommand(platform, { kind: "git", cwd }, [
        "git",
        "-c",
        "core.fsmonitor=false",
        "--no-optional-locks",
        ...args,
      ]),
      cwd,
      timeout: "15 seconds",
      maxOutputBytes,
      outputMode: "truncate",
    })
    .pipe(Effect.option);
  if (Option.isSome(result) && result.value.code === 0 && !result.value.stdoutTruncated) {
    return result.value.stdout;
  }
});
