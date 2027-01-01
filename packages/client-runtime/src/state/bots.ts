import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BotWhen } from "@t3tools/contracts/bots";

const WEEKDAYS = [1, 2, 3, 4, 5];

/** How each language says it. The longer words come first, so "every weekday" is not cut short. */
const ON_WEEKDAYS =
  /every weekday|(?:on )?weekdays|jeden werktag|an werktagen|werktags|cada día laborable|de lunes a viernes|entre semana|chaque jour ouvré|du lundi au vendredi|en semaine|平日(?:に|は|の)?|평일(?:마다|에)?|w każdy dzień roboczy|w dni robocze|todo dia útil|nos dias úteis|de segunda a sexta|каждый будний день|по будням|в будние дни|varje vardag|på vardagar|每个工作日|工作日/iu;
const EVERY_DAY =
  /every (?:day|morning)|daily|jeden (?:tag|morgen)|täglich|todos los días|cada (?:día|mañana)|tous les (?:jours|matins)|chaque (?:jour|matin)|毎日|毎朝|매일(?: 아침)?|codziennie|każdego dnia|todos os dias|todo dia|каждый день|каждое утро|ежедневно|varje (?:dag|morgon)|每天(?:早上)?/iu;
/** Sunday first, as in `Date`. */
const ONE_DAY = [
  /(?:every|on) sundays?|jeden sonntag|sonntags|(?:cada|todos los) domingos?|(?:chaque|tous les) dimanches?|毎週日曜日?|매주 일요일|w każdą niedzielę|todo domingo|каждое воскресенье|varje söndag|每周[日天]/iu,
  /(?:every|on) mondays?|jeden montag|montags|(?:cada|todos los) lunes|(?:chaque|tous les) lundis?|毎週月曜日?|매주 월요일|w każdy poniedziałek|toda segunda(?:-feira)?|каждый понедельник|varje måndag|每周一/iu,
  /(?:every|on) tuesdays?|jeden dienstag|dienstags|(?:cada|todos los) martes|(?:chaque|tous les) mardis?|毎週火曜日?|매주 화요일|w każdy wtorek|toda terça(?:-feira)?|каждый вторник|varje tisdag|每周二/iu,
  /(?:every|on) wednesdays?|jeden mittwoch|mittwochs|(?:cada|todos los) miércoles|(?:chaque|tous les) mercredis?|毎週水曜日?|매주 수요일|w każdą środę|toda quarta(?:-feira)?|каждую среду|varje onsdag|每周三/iu,
  /(?:every|on) thursdays?|jeden donnerstag|donnerstags|(?:cada|todos los) jueves|(?:chaque|tous les) jeudis?|毎週木曜日?|매주 목요일|w każdy czwartek|toda quinta(?:-feira)?|каждый четверг|varje torsdag|每周四/iu,
  /(?:every|on) fridays?|jeden freitag|freitags|(?:cada|todos los) viernes|(?:chaque|tous les) vendredis?|毎週金曜日?|매주 금요일|w każdy piątek|toda sexta(?:-feira)?|каждую пятницу|varje fredag|每周五/iu,
  /(?:every|on) saturdays?|jeden samstag|samstags|(?:cada|todos los) sábados?|(?:chaque|tous les) samedis?|毎週土曜日?|매주 토요일|w każdą sobotę|todo sábado|каждую субботу|varje lördag|每周六/iu,
];
const CLOCK =
  /(?:(?<![\p{L}\p{N}])(?:at|um|a las?|à|o(?: godz\.?)?|às|в|kl\.?)\s*)(?<h>\d{1,2})(?:\s?[:.h時시点]\s?(?<m>\d{2})分?|\s?(?:uhr|h|時|시|点))?(?:\s?(?<half>am|pm))?(?![\p{N}])|(?<![\p{N}])(?<h2>\d{1,2})(?::(?<m2>\d{2})(?:\s?(?<half2>am|pm))?|\s?(?:(?<half3>am|pm)|[時시点](?:(?<m3>\d{2})[分분])?))(?:に|에)?(?![\p{N}])/iu;
const NEW_COMMIT =
  /(?:when(?:ever)? there is|on|for|after|with) (?:a|each|every) (?:new )?commit|bei jedem (?:neuen )?commit|(?:con|en) cada (?:nuevo )?commit|à chaque (?:nouveau )?commit|(?:新しい)?コミットごとに|(?:새 )?커밋마다|przy każdym (?:nowym )?commicie|a cada (?:novo )?commit|при каждом (?:новом )?коммите|vid varje (?:ny )?commit|每次(?:新)?提交(?:时|後|后)?/iu;
const PULL_REQUEST =
  /(?:when(?:ever)? (?:a|the) pull request changes|(?:on|for) (?:each|every) pull request(?: change)?)|bei jede[rm] (?:änderung eines )?pull[ -]requests?|(?:con|en) cada pull request|à chaque pull request|プルリクエストごとに|풀 리퀘스트마다|przy każdym pull requeście|a cada pull request|при каждом pull request|vid varje pull request|每个拉取请求/iu;

/** What a sentence says about a Bot: when it works, in which project, and the rest as its work. */
export function readBotSentence(
  sentence: string,
  projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>,
): {
  readonly when: BotWhen | null;
  readonly projectId: ProjectId | null;
  readonly prompt: string;
} {
  let rest = sentence.trim();
  const take = (pattern: RegExp) => {
    const found = pattern.exec(rest);
    if (found !== null)
      rest = `${rest.slice(0, found.index)} ${rest.slice(found.index + found[0].length)}`;
    return found;
  };
  const when = ((): BotWhen | null => {
    if (take(PULL_REQUEST)) return { type: "pull-request" };
    if (take(NEW_COMMIT)) return { type: "commit", branch: "main" as never, commits: "pushed" };
    const weekdays = take(ON_WEEKDAYS)
      ? WEEKDAYS
      : ONE_DAY.flatMap((day, index) => (take(day) ? [index] : []));
    const daily = weekdays.length === 0 && take(EVERY_DAY) !== null;
    if (weekdays.length === 0 && !daily) return null;
    const clock = take(CLOCK)?.groups;
    const half = (clock?.half ?? clock?.half2 ?? clock?.half3)?.toLowerCase();
    const said = Number(clock?.h ?? clock?.h2 ?? 9);
    const hour = half === undefined ? said : (said % 12) + (half === "pm" ? 12 : 0);
    const minute = Number(clock?.m ?? clock?.m2 ?? clock?.m3 ?? 0);
    const possible = hour < 24 && minute < 60;
    return {
      type: "time",
      timeOfDay: possible
        ? `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
        : "09:00",
      ...(daily ? {} : { weekdays }),
    };
  })();
  const words = rest
    .replace(/\s+/gu, " ")
    .replace(/ ([,.;:、。，])/gu, "$1")
    .replace(/^[\s,.;:、。，]+|[\s,;:、，]+$/gu, "");
  const prompt =
    words === "" ? sentence.trim() : words.charAt(0).toLocaleUpperCase() + words.slice(1);
  return { when, projectId: namedProject(sentence, projects), prompt };
}

/** The project whose name stands in the sentence as words of its own, the longest name first. */
function namedProject(
  sentence: string,
  projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>,
) {
  const text = sentence.toLocaleLowerCase();
  const isWord = (character: string | undefined) =>
    character !== undefined && /[\p{Script=Latin}\p{Script=Cyrillic}\p{N}]/u.test(character);
  const stands = (title: string) => {
    for (let at = text.indexOf(title); at !== -1; at = text.indexOf(title, at + 1)) {
      if (!isWord(text[at - 1]) && !isWord(text[at + title.length])) return true;
    }
    return false;
  };
  return (
    projects
      .filter(({ title }) => title.trim() !== "" && stands(title.trim().toLocaleLowerCase()))
      .sort((left, right) => right.title.length - left.title.length)[0]?.id ?? null
  );
}

/** A short name from the work itself, to change before or after. */
export function botNameFrom(prompt: string) {
  const line = prompt.split("\n", 1)[0]!.replace(/[.。!?！？].*$/u, "");
  if (line.length <= 32) return line;
  const cut = line.slice(0, 32);
  const space = cut.lastIndexOf(" ");
  return (space > 12 ? cut.slice(0, space) : cut).replace(/[\s,;:、，]+$/u, "");
}
