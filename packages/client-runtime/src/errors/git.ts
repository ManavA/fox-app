import type { AgentProgram } from "@t3tools/contracts/agentPrograms";
import { GitCommandError } from "@t3tools/contracts/git";
import { msg, type M, mSource } from "gt-i18n";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { type MarkedText, resolveMarkedText } from "./markedText.ts";

const isGitCommandError = Schema.is(GitCommandError);

/** One sentence that names what still runs, for a question or an error. */
export const programsRunningText = (programs: ReadonlyArray<AgentProgram>): MarkedText => [
  programs.length === 0
    ? msg(
        "Fox cannot see which programs of agents still run here, so one of them could change files at the same time.",
      )
    : msg`These programs still run and can change this folder: ${{ programs: programs.map(({ name }) => name).join(", ") }}.`,
];

/** The question as plain text, with every program, for apps that show a system dialog. */
export const programsQuestionText = (programs: ReadonlyArray<AgentProgram>, m: M) =>
  programs.length === 0
    ? {
        title: m(msg("Continue anyway?")),
        message: resolveMarkedText(programsRunningText(programs), m),
        confirm: m(msg("Continue anyway")),
      }
    : {
        title: m(msg("Stop these programs first?")),
        message: [
          m(
            msg(
              "They still run and can change this folder. You may be using some of them yourself.",
            ),
          ),
          ...programs.map(({ name, command, chat, since }) =>
            [
              name,
              command,
              m(
                msg`Chat “${{ chat }}”, since ${{ time: DateTime.formatLocal(DateTime.makeUnsafe(since), { dateStyle: "medium", timeStyle: "short" }) }}`,
              ),
            ].join("\n"),
          ),
        ].join("\n\n"),
        confirm: m(msg("Stop and continue")),
      };

/** The programs that kept Git from writing files, when that is why it failed. */
export const programsRunning = (error: unknown): ReadonlyArray<AgentProgram> | null =>
  isGitCommandError(error) && error.reason === "programs_running" ? (error.programs ?? []) : null;

/** The text of a Git failure Fox itself explains; Git's own messages stay in English. */
export function gitCommandErrorText(error: unknown): MarkedText | undefined {
  const programs = programsRunning(error);
  if (programs !== null) return programsRunningText(programs);
  if (isGitCommandError(error) && error.reason === "author_unknown")
    return [
      msg(
        'Git needs a name and email for your commits. In a terminal, run git config --global user.name "Your name" and git config --global user.email "you@example.com", then commit again.',
      ),
    ];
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
