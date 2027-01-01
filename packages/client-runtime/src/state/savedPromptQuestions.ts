import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type SavedPrompt,
  SavedPromptError,
  type SavedPromptPlace,
  type SavedPromptSaveInput,
  type SavedPromptSaveResult,
} from "@t3tools/contracts/savedPrompts";
import { fillPromptBlanks, promptBlanks, toPromptName } from "@t3tools/shared/promptBlanks";
import { foldSearchText } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { msg, mSource } from "gt-i18n";

import { type AtomCommandResult, squashAtomCommandFailure } from "./runtime.ts";

const isSavedPromptError = Schema.is(SavedPromptError);

/** The dialogs of a phone. Undefined means the person cancelled. */
export interface PromptQuestions {
  readonly askText: (question: {
    readonly title: string;
    readonly message?: string;
    readonly confirmText: string;
  }) => Promise<string | undefined>;
  readonly choose: (title: string, options: ReadonlyArray<string>) => Promise<number | undefined>;
  readonly confirm: (title: string, message: string, confirmText: string) => Promise<boolean>;
  readonly tell: (title: string) => void;
}

/** Where a saved prompt comes from, as the lists name it. */
export const SAVED_PROMPT_PLACES: Readonly<Record<SavedPromptPlace, string>> = {
  project: msg("This project"),
  shared: msg("Project files"),
  all: msg("All projects"),
};

/** Why the server kept a prompt out. */
export function savedPromptProblem(
  failed: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  m: typeof mSource = mSource,
): string {
  const error = squashAtomCommandFailure(failed);
  return isSavedPromptError(error) && error.reason === "unreadable"
    ? m(
        msg(
          "The project has a file with this name that cannot be shown here. Choose another name.",
        ),
      )
    : m(msg("The prompt was not saved. Check the connection and try again."));
}

/** Those whose name or text holds the query, names first. */
export function matchSavedPrompts(
  prompts: ReadonlyArray<SavedPrompt>,
  query: string,
): ReadonlyArray<SavedPrompt> {
  const wanted = foldSearchText(query);
  const named = prompts.filter(({ name }) => foldSearchText(name).includes(wanted));
  return [
    ...named,
    ...prompts.filter(
      (prompt) => !named.includes(prompt) && foldSearchText(prompt.text).includes(wanted),
    ),
  ];
}

/** The prompt's text with its blanks asked one by one; undefined when the person cancelled. */
export async function fillPromptByAsking(
  prompt: SavedPrompt,
  questions: Pick<PromptQuestions, "askText">,
  m: typeof mSource = mSource,
): Promise<string | undefined> {
  const answers: Record<string, string> = {};
  for (const blank of promptBlanks(prompt.text)) {
    const answer = await questions.askText({
      title: blank,
      message: `/${prompt.name} · ${m(SAVED_PROMPT_PLACES[prompt.place])}`,
      confirmText: m(msg("Continue")),
    });
    if (answer === undefined) return undefined;
    answers[blank] = answer;
  }
  return fillPromptBlanks(prompt.text, answers);
}

/** Asks for the name and the place of a prompt, and before it replaces another one. */
export async function savePromptByAsking(
  input: {
    readonly text: string;
    readonly projectId: ProjectId | null;
    readonly projectTitle: string;
  },
  questions: PromptQuestions,
  save: (input: SavedPromptSaveInput) => Promise<AtomCommandResult<SavedPromptSaveResult, unknown>>,
  m: typeof mSource = mSource,
): Promise<void> {
  const typed = await questions.askText({
    title: m(msg("Save as prompt")),
    message: m(msg("Name")),
    confirmText: m(msg("Continue")),
  });
  const name = toPromptName(typed ?? "");
  if (name === "") return;
  let place: SavedPromptPlace = "all";
  if (input.projectId !== null) {
    const places = ["project", "all", "shared"] as const;
    const chosen = await questions.choose(`/${name}`, [
      m(msg`Only in ${{ project: input.projectTitle }}`),
      m(msg("In all projects")),
      m(msg("In the project's files, to share with Git")),
    ]);
    if (chosen === undefined || places[chosen] === undefined) return;
    place = places[chosen];
  }
  const prompt: SavedPrompt = { name, text: input.text, place };
  const { projectId } = input;
  let result = await save({ projectId, prompt, replaces: null });
  if (result._tag === "Success" && result.value._tag === "Exists") {
    const { text } = result.value;
    const replace = await questions.confirm(
      m(msg`/${{ name }} is there already with this text:`),
      text.slice(0, 500),
      m(msg("Replace")),
    );
    if (!replace) return;
    result = await save({ projectId, prompt, replaces: text });
  }
  questions.tell(
    result._tag === "Failure"
      ? savedPromptProblem(result, m)
      : result.value._tag === "Saved"
        ? m(msg`Saved as /${{ name }}`)
        : m(msg("The prompt was not saved. Check the connection and try again.")),
  );
}
