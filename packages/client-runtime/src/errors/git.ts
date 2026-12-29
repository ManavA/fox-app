import { GitCommandError } from "@t3tools/contracts/git";
import { msg, type M, mSource } from "gt-i18n";
import * as Schema from "effect/Schema";

import { type MarkedText, resolveMarkedText } from "./markedText.ts";

const isGitCommandError = Schema.is(GitCommandError);

/** One sentence that names what still runs, for a question or an error. */
export const programsRunningText = (programs: ReadonlyArray<string>): MarkedText => [
  programs.length === 0
    ? msg("Fox cannot tell which programs of agents still run in this folder.")
    : msg`These programs still run and can change this folder: ${{ programs: programs.join(", ") }}.`,
];

/** The programs that kept Git from writing files, when that is why it failed. */
export const programsRunning = (error: unknown): ReadonlyArray<string> | null =>
  isGitCommandError(error) && error.reason === "programs_running" ? (error.programs ?? []) : null;

/** The text of a Git failure Fox itself explains; Git's own messages stay in English. */
export function gitCommandErrorText(error: unknown): MarkedText | undefined {
  const programs = programsRunning(error);
  if (programs !== null) return programsRunningText(programs);
  return isGitCommandError(error) && error.reason === "special_file" && error.file !== undefined
    ? [
        msg`${{ file: error.file }} is not a normal file, so Git cannot read this folder. Remove it and try again.`,
      ]
    : undefined;
}

// Toasts clamp to a line or a few, so a Git failure shows its detail and reason
// rather than the message's internal operation and cwd prefix.
export function gitCommandErrorDetail(error: unknown, resolve: M = mSource): string | null {
  if (!isGitCommandError(error)) return null;
  const text = gitCommandErrorText(error);
  if (text !== undefined) return resolveMarkedText(text, resolve);
  return error.reason === undefined ? error.detail : `${error.detail} (${error.reason})`;
}
