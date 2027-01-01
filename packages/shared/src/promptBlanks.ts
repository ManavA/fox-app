/** A name in braces, such as `{file}`. Code braces hold other characters and stay text. */
const BLANK = /(?<![\\$\w{])\{([\p{L}][\p{L}\p{M}\p{N} _-]{0,39})\}(?!\})/gu;

/** Each blank of a saved prompt once, in order. */
export const promptBlanks = (text: string): ReadonlyArray<string> => [
  ...new Set([...text.matchAll(BLANK)].map(([, name]) => name!)),
];

/** A blank without an answer stays as it is written. */
export const fillPromptBlanks = (text: string, answers: Readonly<Record<string, string>>): string =>
  text.replace(
    BLANK,
    (blank, name: string) => (Object.hasOwn(answers, name) && answers[name]) || blank,
  );

/** The name a person typed, as a prompt can have it: "Fix the tests" becomes "fix-the-tests". */
export const toPromptName = (typed: string): string =>
  [
    ...typed
      .normalize("NFC")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, ""),
  ]
    .slice(0, 64)
    .join("")
    .slice(0, 64)
    .replace(/-+$/u, "");
