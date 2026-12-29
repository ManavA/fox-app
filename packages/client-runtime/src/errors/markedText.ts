import { isMsg, mSource, type M, type Msg } from "gt-i18n";
import * as Schema from "effect/Schema";

/** What `msg()` returns: plain text, or an object that carries the text's values or context. */
export type Marked = string | Msg;
export const Marked = Schema.Union([Schema.String, Schema.declare(isMsg)]);
export const isMarked = Schema.is(Marked);

/**
 * One or more `msg()` sentences shown together, joined by a space. Errors carry it beside
 * their English `message` so logs and English comparisons keep working.
 */
export type MarkedText = ReadonlyArray<Marked>;
export const MarkedText = Schema.Array(Marked);
export const isMarkedText = Schema.is(MarkedText);

export function markedTextEnglish(text: MarkedText): string {
  return resolveMarkedText(text);
}

export function resolveMarkedText(text: MarkedText, resolve: M = mSource): string {
  return text.map((sentence) => resolve(sentence)).join(" ");
}
