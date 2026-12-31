import { foldSearchQuery } from "./paletteSearch.ts";

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/u;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;

/** Words that carry the form of a request, not its subject. */
const STOP = new Set(
  (
    "a an the this that these those it its is are was were be been am do does did done doing i me my we us our you your he she they them their " +
    "to of in on at by for from with and or but if then than as so up out into about over when where which what who whom whose why how " +
    "can could should would will shall may might must please want wants need needs like just some any there here have has had get gets got let lets make makes made " +
    "one ones thing things stuff again also too very really now go goes went put set use used using show me not no dont doesnt didnt cant wont " +
    "chat chats conversation conversations talk talked discuss discussed " +
    "der die das den dem des ein eine einen einem einer eines ist sind war waren sein bin ich mich mir mein meine meinen wir uns unser du dein sie er es ihr " +
    "zu von vom im am auf aus bei fur mit und oder aber wenn dann als wo wer was wie warum wann welche welcher welches welchen kann konnen soll sollen wollen " +
    "bitte haben hat hatte hatten habe nicht kein keine nur auch noch mal wird werden wurde machen mach mache macht zum zur uber nach " +
    "el la los las un una unos unas de del al y o que en por para con mi mis tu su sus es son como donde cuando quien cual se quiero puedo hacer " +
    "le les du et ou est sont je moi mon ma mes nous notre vous votre il elle ce cette ces dans sur pour par avec qui quoi comment quand quel quelle ne pas veux peux faire"
  ).split(" "),
);

const OFF = new Set(
  "off disable disabled stop no without dont never mute hide quit deactivate less aus ausschalten ausmachen abschalten deaktivieren kein keine ohne nicht nie stumm desactivar apagar sin quitar desactiver couper eteindre sans".split(
    " ",
  ),
);
const ON = new Set(
  "on enable enabled activate allow start always show an einschalten anmachen aktivieren erlauben immer activar encender permitir siempre activer allumer autoriser toujours".split(
    " ",
  ),
);

/** Each line holds words people use for the same thing. Matches through it count less. */
const SAME = `
mail email emails letter
photo picture image pic bild foto imagen screenshot
login signin sign logged anmelden einloggen
password passwort kennwort contrasena
bug error problem issue fault broken fehler
fix fixed repair repaired solve solved correct corrected repariert behoben gefixt
slow slowly lag laggy performance speed langsam lento lent
delete remove erase trash discard loschen entfernen borrar eliminar supprimer
stop halt cancel abort kill anhalten stoppen abbrechen
invoice bill rechnung
payment pay charge zahlung
refund repay money
big large huge gross
small smaller tiny shrink klein
color colour farbe couleur
notification alert reminder benachrichtigung meldung
sound noise audio volume ton
computer laptop machine mac pc rechner
phone mobile smartphone iphone android handy telefon
shortcut hotkey keybinding tastenkurzel
folder directory ordner verzeichnis
decide decided decision agree agreed chose choose entschieden beschlossen
twice double two doppelt zweimal
customer client user kunde
salary wage pay gehalt
tax vat steuer mwst
total sum amount summe betrag
summer daylight dst
night nightly overnight nacht
print printing drucken druck
backup restore recover copy
database db postgres sql datenbank
test tests check checks spec
pipeline ci build workflow
crash restart restarts
memory ram leak
docker container
upload uploading attach
migration migrate schema
translate translation ubersetzen
limit throttle
role permission access allowed
card visa mastercard
discount rabatt coupon
store stored save saved keep
deploy release ship deployment
`
  .trim()
  .split("\n")
  .map((line) => line.split(" "));

const ENDINGS =
  /(?:ungen|ingly|ation|ations|ments|ment|ings|ing|edly|ies|ied|ung|lich|ers|en|er|em|es|ed|ly|e|s|n)$/;

/** A short common form for the endings of English, German, Spanish and French. Not a real word. */
export function askStem(word: string): string {
  if (word.length <= 3 || !/^[a-z]+$/.test(word)) return word;
  const cut = word.replace(ENDINGS, "");
  const stem = cut.length >= 3 ? cut : word;
  const plain = stem.length > 3 ? stem.replace(/([b-df-hj-np-tv-z])\1$/, "$1") : stem;
  return plain.length > 3 ? plain.replace(/[yi]$/, "") : plain;
}

const RELATED = new Map<string, ReadonlyArray<string>>();
for (const line of SAME) {
  const stems = [...new Set(line.map(askStem))];
  for (const stem of stems) {
    RELATED.set(stem, [...new Set([...(RELATED.get(stem) ?? []), ...stems])]);
  }
}

export const relatedStems = (stem: string): ReadonlyArray<string> => RELATED.get(stem) ?? [];

export interface AskWord {
  readonly word: string;
  readonly stem: string;
  /** Carries the form of the request more than its subject. */
  readonly light: boolean;
}

export function askWords(text: string): AskWord[] {
  const words: AskWord[] = [];
  const spaced = text.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").replace(/['’]/g, "");
  for (const [run] of foldSearchQuery(spaced).matchAll(WORD)) {
    if (!CJK.test(run)) {
      words.push({ word: run, stem: askStem(run), light: STOP.has(run) });
      continue;
    }
    // No spaces between the words of these languages: pairs of letters stand in for words.
    const letters = Array.from(run);
    if (letters.length === 1) words.push({ word: run, stem: run, light: false });
    for (let at = 0; at + 1 < letters.length; at++) {
      const pair = letters[at]! + letters[at + 1]!;
      words.push({ word: pair, stem: pair, light: /^[\u3040-\u309f]{2}$/u.test(pair) });
    }
  }
  return words;
}

/** Whether the request turns something on or off, or null when it does not say. */
export function askDirection(text: string): boolean | null {
  const words = foldSearchQuery(text.replace(/['’]/g, "")).match(WORD) ?? [];
  if (words.some((word) => OFF.has(word)) || /オフ|無効/u.test(text)) return false;
  return words.some((word) => ON.has(word)) || /オン|有効/u.test(text) ? true : null;
}

/** Edits between two words, neighbours swapped counting once; stops above `most`. */
export function askTypos(left: string, right: string, most: number): number {
  if (Math.abs(left.length - right.length) > most) return most + 1;
  let before: number[] = [];
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row++) {
    const current = [row];
    let best = row;
    for (let column = 1; column <= right.length; column++) {
      const same = left[row - 1] === right[column - 1];
      let cost = Math.min(
        previous[column]! + 1,
        current[column - 1]! + 1,
        previous[column - 1]! + (same ? 0 : 1),
      );
      if (
        row > 1 &&
        column > 1 &&
        left[row - 1] === right[column - 2] &&
        left[row - 2] === right[column - 1]
      ) {
        cost = Math.min(cost, before[column - 2]! + 1);
      }
      current.push(cost);
      best = Math.min(best, cost);
    }
    if (best > most) return most + 1;
    before = previous;
    previous = current;
  }
  return previous[right.length]!;
}
