import type { TerminalPrefixKey } from "@t3tools/contracts/settings";

const commands = {
  c: "new",
  s: "split",
  n: "next",
  x: "close",
  "[": "copy",
  Escape: "cancel",
} as const;
type PrefixAction = (typeof commands)[keyof typeof commands] | "prefix";

export function resolveWorkspacePrefix(
  prefix: TerminalPrefixKey,
  armedAt: number | null,
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "repeat"> &
    Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">>,
  now: number,
): { readonly armedAt: number | null; readonly action: PrefixAction | null } {
  if (prefix === "off" || event.isComposing || event.keyCode === 229) {
    return { armedAt: null, action: null };
  }
  if (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === (prefix === "ctrl-b" ? "b" : " ")
  ) {
    return { armedAt: event.repeat ? armedAt : now, action: "prefix" };
  }
  if (
    armedAt !== null &&
    now - armedAt <= 1_500 &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.repeat &&
    Object.hasOwn(commands, event.key)
  ) {
    return { armedAt: null, action: commands[event.key as keyof typeof commands] };
  }
  return { armedAt: null, action: null };
}
