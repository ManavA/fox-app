import { foldSearchQuery } from "@t3tools/shared/paletteSearch";

import type { AskKind } from "./ask.ts";

export interface AskTask {
  readonly mode: "send" | "plan" | "race";
  /** How many agents a race asks for. */
  readonly agents: number;
  readonly text: string;
}

const NUMBERS: Readonly<Record<string, number>> = {
  two: 2,
  both: 2,
  three: 3,
  four: 4,
  several: 3,
  multiple: 3,
  some: 3,
  zwei: 2,
  drei: 3,
  vier: 4,
  mehrere: 3,
  dos: 2,
  tres: 3,
  cuatro: 4,
  varios: 3,
  deux: 2,
  trois: 3,
  quatre: 4,
  plusieurs: 3,
};
const COUNT = `(?:\\d{1,2}|${Object.keys(NUMBERS).join("|")})`;
const RACERS =
  "(?:different |other |parallel )?(?:agents?|models?|ais?|bots?|helpers?|workers?|assistants?|agenten|modelle|helfer|agentes|modelos|modeles)";
const RACE = new RegExp(
  `^(?:please )?(?:(?:let|have|ask|get|put|use|start|run|send|lass|lasse|nimm) )?(${COUNT}) ${RACERS}(?: (?:to|on|for|at|work|working|try|trying|race|compete|an|fur|en|sur|para))*\\s+(.+)$`,
  "u",
);
const RACE_LAST = new RegExp(
  `^(.+?) (?:with|by|using|mit|con|avec) (${COUNT}) ${RACERS}(?: at once| in parallel| gleichzeitig)?$`,
  "u",
);
const TRIES = new RegExp(
  `^(?:please )?(?:try|compare|get|give me|make|probiere?|vergleiche?|prueba|essaie) (${COUNT}|a few|different) (?:different )?(?:solutions?|approaches|ways|versions?|attempts|variants?|ideas|options|losungen|varianten|wege|soluciones|solutions)\\b.*$`,
  "u",
);
const PLAN_FIRST =
  /\b(?:plan|sketch|outline|think|design)\b.*\b(?:first|before)\b|\bbefore (?:coding|writing code|changing anything|you start|building)\b|\b(?:zuerst|erst) (?:einen )?plan|\bplan(?:en)?\b.*\bzuerst\b/u;
const TELL =
  /^(?:please )?(?:(?:ask|tell|have|get|let|send|start) (?:an?|the|one|some|another|new)? ?(?:new )?(?:agent|helper|assistant|bot|worker|someone|somebody)|give (?:an?|one|another|the) (?:agent|helper|assistant|bot|worker)|(?:sag|lass|bitte) (?:einen?|einem|dem) (?:agenten|helfer))\b/u;
const PLAN =
  /^(?:please )?(?:(?:(?:make|write|draft|create|give me|i need|show me|work out|come up with|mach|erstelle|schreib)(?: me)? )?(?:a |an |the |einen? )?plan(?: out)?(?: how)?(?: (?:for|to|of|fur|zum|zur))?|think (?:through|about) (?:how )?(?:to )?)\s+(.+)$/u;
const TASK_VERB =
  /^(?:please |can you |could you |i want you to |bitte )?(?:fix|add|write|build|implement|refactor|create|rewrite|replace|migrate|upgrade|update|improve|convert|rename|investigate|debug|explain|optimi[sz]e|speed up|document|extract|simplify|remove|clean up|repair|change|design|port|test|review|figure out|find out|look into|work on|behebe|repariere|schreibe?|baue?|erstelle|fuge|ersetze|verbessere|untersuche|erklare|corrige|anade|escribe|crea|ajoute|ecris|repare)\s+\S+(?:\s+\S+)+/u;

function cutLike(original: string, folded: string, rest: string): string {
  const at = folded.lastIndexOf(rest);
  return folded.length === original.length && at >= 0
    ? original.slice(at, at + rest.length).trim()
    : rest.trim();
}

/** The work a request describes, when it reads like work for an agent. */
export function askTask(query: string): AskTask | null {
  const original = query.replace(/\s+/g, " ").trim();
  const folded = foldSearchQuery(original);
  const first = RACE.exec(folded);
  const last = first ? null : RACE_LAST.exec(folded);
  const count = first?.[1] ?? last?.[2];
  const work = first?.[2] ?? last?.[1];
  if (count !== undefined && work !== undefined) {
    const agents = NUMBERS[count] ?? Number(count);
    if (agents >= 2) {
      return { mode: "race", agents: Math.min(4, agents), text: cutLike(original, folded, work) };
    }
  }
  const plan = PLAN.exec(folded)?.[1];
  if (plan) return { mode: "plan", agents: 1, text: cutLike(original, folded, plan) };
  if (PLAN_FIRST.test(folded)) return { mode: "plan", agents: 1, text: original };
  const tries = TRIES.exec(folded)?.[1];
  if (tries) return { mode: "race", agents: Math.min(4, NUMBERS[tries] ?? 3), text: original };
  return TASK_VERB.test(folded) || TELL.test(folded)
    ? { mode: "send", agents: 1, text: original }
    : null;
}

type Hints = Partial<Record<AskKind, number>>;
const FORMS: ReadonlyArray<readonly [RegExp, Hints]> = [
  [
    /\b(?:which|what|the|that|find|open|in welchem|welcher) (?:chat|conversation|discussion|talk|gesprach)\b(?! (?:font|theme|width))|\bchat (?:about|where|that|with|on|uber|mit|wo)\b|\bthe one (?:about|where|that|with)\b|\b(?:when|where) (?:did|have) (?:we|i) (?:talk|discuss|fix|solve|change|speak|ask|make|made)|\bwhere (?:we|i) (?:talked|fixed|solved|changed|discussed|made)\b|\b(?:wo|wann) haben? (?:wir|ich)\b|\bwhy did\b/u,
    { chat: 0.4, action: -0.25, setting: -0.3 },
  ],
  [
    /^where (?:do|does|is|are|did)\b(?!.*\bsetting)|\b(?:code|function|method|class|file|source|script|funktion|datei) (?:that|which|for|to|where|die|der|fur|with|of)\b|^(?:what|which) (?:code|function|file|part)\b|^(?:(?:the|find|open|show|me) )*(?:\S+ ){1,2}(?:code|function|file|datei)$|^wo (?:wird|werden|ist|sind)\b/u,
    { code: 0.35, file: 0.2, chat: -0.05, action: -0.2, setting: -0.15 },
  ],
  [
    /\b(?:did|have|had) we (?:decide|agree|choose|chose|pick|say|settle)|\bwe (?:decided|agreed|chose)\b|\b(?:decision|decided|agreement|rule|convention|note|notes|policy)\b|\bhow do we\b|\bwhen (?:can|do|may|are) we\b|\bwhy (?:not|do we|dont we|did we|no|are we|is|isnt)\b|\bare we allowed\b|\bhaben wir (?:beschlossen|entschieden)/u,
    { note: 0.45, chat: 0.05, action: -0.25, setting: -0.3 },
  ],
  [/\b(?:page|tab|website|site|docs|documentation|web|seite)\b/u, { page: 0.3 }],
  [/\b(?:terminal|console|shell|log|logs|server|konsole)\b/u, { terminal: 0.2 }],
  [/\bskill\b/u, { skill: 0.3 }],
  [/\bprojects?\b/u, { project: 0.1 }],
];

/** Which kinds of thing the form of a request points at. */
export function askHints(query: string): Hints {
  const folded = foldSearchQuery(query.replace(/['’]/g, ""));
  const hints: Hints = {};
  for (const [form, kinds] of FORMS) {
    if (!form.test(folded)) continue;
    for (const [kind, amount] of Object.entries(kinds) as Array<[AskKind, number]>) {
      hints[kind] = (hints[kind] ?? 0) + amount;
    }
  }
  return hints;
}

export const asksForFailure = (query: string): boolean =>
  /\b(?:failing|failed|broken|red|fehlgeschlagene?r?|kaputte?r?) (?:test|check|spec)s?\b|\btests? (?:that|which|is|are) (?:fail|red|broken)/u.test(
    foldSearchQuery(query),
  );
