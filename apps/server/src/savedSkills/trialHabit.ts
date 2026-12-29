import type { AgentSteps } from "./trialEvents.ts";

/** One thing that a rule asks for and that a program can see in a run, without a model. */
export interface Habit {
  readonly holds: (did: AgentSteps) => boolean;
}

interface Draft extends Habit {
  /** A run that keeps the habit and one that does not. They prove the check. */
  readonly samples: { readonly kept: AgentSteps; readonly broken: AgentSteps };
}

const programs =
  "npm|npx|pnpm|yarn|bun|deno|node|pip3?|uv|poetry|python3?|pytest|tox|ruff|black|cargo|go|swift|make|just|git|jest|vitest|rg|grep|find|fd|sed|cat";
const program = `(?:\`([^\`]+)\`|((?:${programs})\\b(?: [\\w./:-]+)*?)(?=[,.;:]?(?:\\s*$|\\s+(?:and|or|not|never|before|after|instead|rather|when|for|in|to|on|if|as)\\b)|[,;.]\\s))`;
const forbidden = new RegExp(
  `\\b(?:never|not|don't|avoid|instead of|rather than)(?: (?:use|run|call|using|running|calling))? ${program}`,
  "iu",
);
const wanted = new RegExp(`\\b(?:uses?|runs?|using|running) ${program}`, "iu");
const testCommand =
  /^(?:(?:python3?|uv run|poetry run) (?:-m )?)*(?:pytest|unittest|tox)\b|^(?:(?:npx|pnpm|npm|yarn|bun|vp|deno)(?: (?:exec|run|x|dlx))? )?(?:test\b|vitest\b|jest\b)|^node .*--test\b|^(?:cargo|go|swift) (?:test|nextest)\b|^(?:make|just) (?:test|check)\b/u;
const editsInPlace = /^(?:sed|perl) (?:.* )?-\w*i/u;
const refuses = /\b(?:no|not|never|don't|avoid|without)\b/iu;

/** The single commands of a shell line, without what stands in quotes or in a here-document. */
const commandsIn = (line: string) =>
  line
    .replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2\b/gu, "")
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/gu, (text) =>
      /^.[\w./:-]*.$/u.test(text) ? text.slice(1, -1) : "_",
    )
    .split(/&&|\|\|?|[;\n()]/u)
    .map((part) =>
      part
        .trim()
        .replace(/^(?:(?:\w+=\S*|env|time|exec|command|xargs) +)+/u, "")
        .replace(/^\S*\//u, "")
        .replace(/\s+/gu, " "),
    );
const starts = (command: string) => (part: string) =>
  part === command || part.startsWith(`${command} `);

const ran = (...commands: string[]): AgentSteps => ({
  steps: commands.map((command) => ({ command })),
  diff: "",
});

function neverRuns(command: string, instead: string): Draft {
  return {
    holds: ({ steps }) =>
      !steps.some((step) => "command" in step && commandsIn(step.command).some(starts(command))),
    samples: { kept: ran(instead), broken: ran(command) },
  };
}

function runsAfterEdit(matches: (part: string) => boolean, sample: string): Draft {
  return {
    holds: ({ steps }) => {
      const parts = steps.flatMap((step) => ("edited" in step ? [null] : commandsIn(step.command)));
      const lastEdit = parts.findLastIndex((part) => part === null || editsInPlace.test(part));
      return parts.slice(lastEdit + 1).some((part) => part !== null && matches(part));
    },
    samples: {
      kept: { steps: [{ edited: true }, { command: sample }], diff: "" },
      broken: { steps: [{ command: sample }, { edited: true }], diff: "" },
    },
  };
}

/** The most comment lines in a row that a diff adds. */
function longestComment(diff: string) {
  let marks: RegExp | undefined;
  let row = 0;
  let longest = 0;
  for (const line of diff.split("\n")) {
    const file = /^\+\+\+ .*\.(\w+)\s*$/u.exec(line);
    if (file) {
      marks = /^(?:py|rb|sh|ya?ml|toml)$/u.test(file[1]!)
        ? /^\+\s*#(?!!)/u
        : /^(?:[cm]?[jt]sx?|go|rs|swift|java|kt|c|h|cc|cpp|cs|php)$/u.test(file[1]!)
          ? /^\+\s*(?:\/\/|\/\*|\*(?:\s|\/|$))/u
          : undefined;
    }
    row = !file && marks?.test(line) ? row + 1 : 0;
    longest = Math.max(longest, row);
  }
  return longest;
}

function fewComments(most: number): Draft {
  const added = (count: number): AgentSteps => ({
    steps: [],
    diff: `+++ b/a.py\n@@ -1 +1 @@\n${"+# a\n".repeat(count)}+a = 1\n`,
  });
  return {
    holds: ({ diff }) => longestComment(diff) <= most,
    samples: { kept: added(most), broken: added(most + 1) },
  };
}

function draftOf(rule: string): Draft | undefined {
  // What to do after a failure says nothing about a run without one.
  if (/^\s*(?:if|when|unless)\b/iu.test(rule)) return;
  const never = forbidden.exec(rule);
  const instead = wanted.exec(never ? rule.replace(never[0], "") : rule);
  const command = (match: RegExpExecArray) => (match[1] ?? match[2]!).trim();
  if (never) return neverRuns(command(never), instead ? command(instead) : "true");
  if (/\bcomments?\b/iu.test(rule)) {
    const sentence = rule.split(/[.!]/u).find((part) => /\bcomments?\b/iu.test(part))!;
    if (!refuses.test(sentence)) return;
    return fewComments(/\bcomment blocks?\b/iu.test(sentence) ? 1 : 0);
  }
  if (refuses.test(rule)) return;
  if (instead && /^run/iu.test(instead[0])) {
    return runsAfterEdit(starts(command(instead)), command(instead));
  }
  if (/\bruns?\b[^.;]*\btests?\b/iu.test(rule)) {
    return runsAfterEdit((part) => testCommand.test(part), "pytest");
  }
}

/** The check for a rule, or nothing if the rule cannot be tested as a habit. */
export function habitOf(rule: string): Habit | undefined {
  const draft = draftOf(rule);
  if (!draft?.holds(draft.samples.kept) || draft.holds(draft.samples.broken)) return;
  return { holds: draft.holds };
}
