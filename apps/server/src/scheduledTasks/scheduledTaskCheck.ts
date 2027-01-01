// oxlint-disable effecttsgo/node-builtin-import -- the output is hashed chunk by chunk as it arrives
import * as NodeCrypto from "node:crypto";

import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import type { ScheduledTaskCheckResult } from "@t3tools/contracts/scheduledTask";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { checkEnvironment } from "../checkEnvironment.ts";
import type * as ProcessRunner from "../processRunner.ts";

const CHECK_TIMEOUT = "60 seconds";
const CHECK_OUTPUT_BYTES = 16_384;
// Not executable and not found, from a POSIX shell and from cmd.exe.
const CHECK_NOT_RUN_CODES: ReadonlySet<number> = new Set([126, 127, 9009]);

// What a check needs to reach other computers, such as `git fetch`.
const NETWORK = [
  "SSH_AUTH_SOCK",
  "GIT_SSH_COMMAND",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "NO_PROXY",
  "no_proxy",
];
const PROXIES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
];

/** The agent and the person read what a check prints, so a proxy with a password stays out. */
const taskCheckEnvironment = (source: Readonly<Record<string, string | undefined>>) =>
  checkEnvironment(source, [...NETWORK, ...PROXIES.filter((name) => !source[name]?.includes("@"))]);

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
  readonly maxOutputBytes?: number | undefined;
}) {
  const shell = (yield* HostProcess.isWindows) ? "cmd.exe" : "/bin/sh";
  const env = taskCheckEnvironment(yield* HostProcess.Environment);
  const runIn = Effect.fnUntraced(function* (folder: string) {
    // One hash for each stream: how the two mix changes from run to run.
    const printed = NodeCrypto.createHash("sha256");
    const errors = NodeCrypto.createHash("sha256");
    const result = yield* input.processRunner.run({
      command: shell,
      args: [input.script],
      shell: true,
      cwd: folder,
      env,
      onlyEnv: true,
      // Ends the input at once, so a command that asks a question does not wait for an answer.
      stdin: "",
      timeout: CHECK_TIMEOUT,
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: input.maxOutputBytes ?? CHECK_OUTPUT_BYTES,
      outputMode: "truncate",
      onStdoutChunk: (chunk) => {
        printed.update(chunk);
      },
      onStderrChunk: (chunk) => {
        errors.update(chunk);
      },
    });
    const all = NodeCrypto.createHash("sha256")
      .update(input.script)
      .update("\0")
      .update(printed.digest())
      .update(errors.digest());
    return { ...result, printed: all.digest("hex") };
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
  const { code, stdout, stderr, stdoutTruncated, stderrTruncated, timedOut, printed } = ran.success;
  if (timedOut) return checkFailed(`Gate script timed out after ${CHECK_TIMEOUT}.`);
  const said = stderr.trim();
  const output = [stdout.trim(), said].filter((text) => text !== "").join("\n");
  const shared = { exitCode: code, output, outputCut: stdoutTruncated || stderrTruncated, printed };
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
