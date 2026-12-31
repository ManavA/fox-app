import type { AskCandidate, AskChoice } from "@t3tools/client-runtime/ask-meaning";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useState } from "react";

import { useServerConfigs } from "../../state/entities";
import { foxChoose } from "../../state/fox";
import { useEnvironmentQuery } from "../../state/query";

const PAUSE_MS = 120;
const NONE: ReadonlyArray<AskChoice> = [];

interface Asked {
  readonly words: string;
  readonly candidates: ReadonlyArray<AskCandidate>;
}

const wordsOf = (query: string) => query.trim().slice(0, 200);

/** What to ask the local decision model for this request, as a key; empty for nothing. */
export function askQuestion(query: string, candidates: ReadonlyArray<AskCandidate>): string {
  const words = wordsOf(query);
  return words.length < 3 || candidates.length < 2 ? "" : JSON.stringify({ words, candidates });
}

/** What the local decision model thinks was meant. Without one the words alone decide. */
export function useAskMeaning(environmentId: EnvironmentId | null, query: string) {
  const configs = useServerConfigs();
  const isOffered =
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.chooseName === true;
  const [question, setQuestion] = useState("");
  const [last, setLast] = useState<{
    readonly words: string;
    readonly choices: ReadonlyArray<AskChoice>;
  } | null>(null);
  const asked = question === "" ? null : (JSON.parse(question) as Asked);
  const answer = useEnvironmentQuery(
    isOffered && asked !== null
      ? foxChoose({
          environmentId,
          input: { words: asked.words, names: asked.candidates.map(({ label }) => label) },
        })
      : null,
  );
  const likely = answer.data?.likely;
  if (asked !== null && likely?.length === asked.candidates.length) {
    const choices = asked.candidates.map(({ id }, at) => ({ id, probability: likely[at]! }));
    if (last?.words !== asked.words || !sameChoices(last.choices, choices)) {
      setLast({ words: asked.words, choices });
    }
  }
  return {
    isOffered,
    /** The last answer for these words, kept while late rows are asked about again. */
    choices: last?.words === wordsOf(query) ? last.choices : NONE,
    setQuestion,
  };
}

/** Asks once the person pauses. */
export function useAskAfterPause(question: string, ask: (question: string) => void) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A timer that ends with the next key.
  useEffect(() => {
    const timer = window.setTimeout(() => ask(question), PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [question, ask]);
}

function sameChoices(left: ReadonlyArray<AskChoice>, right: ReadonlyArray<AskChoice>) {
  return (
    left.length === right.length &&
    left.every(
      ({ id, probability }, at) => id === right[at]!.id && probability === right[at]!.probability,
    )
  );
}
