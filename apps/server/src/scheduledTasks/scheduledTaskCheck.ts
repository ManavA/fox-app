// oxlint-disable effecttsgo/node-builtin-import -- the output is hashed chunk by chunk as it arrives
import * as NodeCrypto from "node:crypto";

import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import type { ScheduledTaskCheckResult } from "@t3tools/contracts/scheduledTask";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import type * as ProcessRunner from "../processRunner.ts";

const CHECK_TIMEOUT = "60 seconds";
const CHECK_OUTPUT_BYTES = 16_384;
// Not executable and not found, from a POSIX shell and from cmd.exe.
const CHECK_NOT_RUN_CODES: ReadonlySet<number> = new Set([126, 127, 9009]);

export type CheckOutcome = ScheduledTaskCheckResult & {
  /** Names the command and all it printed, past the part that is kept. */
  readonly printed: string | null;
};

export const checkFailed = (detail: string): CheckOutcome => ({
  outcome: "failed",
  detail,
  exitCode: null,
  output: "",
  outputCut: false,
  printed: null,
});

export const runTaskCheck = Effect.fn("scheduledTasks.runTaskCheck")(function* (input: {
  readonly processRunner: ProcessRunner.ProcessRunner["Service"];
  readonly script: string;
  readonly folder: string;
  /** Storage cleanup removes a chat's folder copy but keeps its path; only the run recreates it. */
  readonly fallbackFolder: string | undefined;
}) {
  const shell = (yield* HostProcess.isWindows) ? "cmd.exe" : "/bin/sh";
  const runIn = Effect.fnUntraced(function* (folder: string) {
    const printed = NodeCrypto.createHash("sha256").update(input.script).update("\0");
    const result = yield* input.processRunner.run({
      command: shell,
      args: [input.script],
      shell: true,
      cwd: folder,
      // Ends the input at once, so a command that asks a question does not wait for an answer.
      stdin: "",
      timeout: CHECK_TIMEOUT,
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: CHECK_OUTPUT_BYTES,
      outputMode: "truncate",
      onStdoutChunk: (chunk) => {
        printed.update(chunk);
      },
    });
    return { ...result, printed: printed.digest("hex") };
  });
  const fallback = input.fallbackFolder;
  const ran = yield* runIn(input.folder).pipe(
    Effect.catchTags({
      ProcessSpawnError: (error) =>
        fallback !== undefined && fallback !== input.folder ? runIn(fallback) : Effect.fail(error),
    }),
    Effect.result,
  );
  if (Result.isFailure(ran))
    return checkFailed(`Gate script could not run: ${ran.failure.message}`);
  const { code, stdout, stderr, stdoutTruncated, timedOut, printed } = ran.success;
  if (timedOut) return checkFailed(`Gate script timed out after ${CHECK_TIMEOUT}.`);
  const said = stderr.trim();
  const output = stdout.trim() === "" && code !== 0 ? said : stdout.trim();
  const shared = { exitCode: code, output, outputCut: stdoutTruncated, printed };
  if (code !== null && CHECK_NOT_RUN_CODES.has(code)) {
    const detail = `The check could not run (exit code ${code}).${said ? ` ${said.slice(0, 500)}` : ""}`;
    return { ...shared, outcome: "failed", detail } satisfies CheckOutcome;
  }
  return {
    ...shared,
    outcome: code === 0 ? "passed" : "nothing_to_do",
    detail: null,
  } satisfies CheckOutcome;
});

/** The task's prompt with what the check printed. A command keeps its own arguments. */
export function promptWithCheckOutput(
  prompt: string,
  script: string,
  check: Pick<CheckOutcome, "output" | "outputCut">,
): string {
  if (check.output === "" || isSlashCommand({ text: prompt, attachments: [] })) return prompt;
  const fence = "`".repeat(
    Math.max(3, ...[...check.output.matchAll(/`+/g)].map(([ticks]) => ticks.length + 1)),
  );
  const head = `${prompt}\n\nOutput of the check before this run${check.outputCut ? " (start only)" : ""}:\n\n${fence}\n$ ${script}\n`;
  const tail = `\n${fence}`;
  const room = PROVIDER_SEND_TURN_MAX_INPUT_CHARS - head.length - tail.length;
  if (room <= 0) return prompt;
  const end = splitsSurrogatePair(check.output, room) ? room - 1 : room;
  return `${head}${check.output.slice(0, end)}${tail}`;
}
