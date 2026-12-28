import type { TerminalPrefixKey } from "@t3tools/contracts/settings";

export const WORKSPACE_PREFIX_HINT_DELAY = 600;

const commands = {
  c: "new",
  s: "split",
  n: "next",
  x: "close",
  "[": "copy",
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  h: "left",
  j: "down",
  k: "up",
  l: "right",
  z: "zoom",
  p: "previous",
  "1": "1",
  "2": "2",
  "3": "3",
  "4": "4",
  "5": "5",
  "6": "6",
  "7": "7",
  "8": "8",
  "9": "9",
  '"': "split-down",
  "%": "split-right",
  ",": "rename",
  "?": "hints",
} as const;

type PrefixAction =
  | (typeof commands)[keyof typeof commands]
  | "prefix"
  | "send-prefix"
  | "cancel"
  | "ignore";

export function resolveWorkspacePrefix(
  prefix: TerminalPrefixKey,
  armedAt: number | null,
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "repeat"> &
    Partial<Pick<KeyboardEvent, "code" | "isComposing" | "keyCode">>,
  now: number,
): { readonly armedAt: number | null; readonly action: PrefixAction | null } {
  if (prefix === "off" || event.isComposing || event.keyCode === 229) {
    return { armedAt: null, action: null };
  }
  const key = event.key.toLowerCase();
  const isPrefix =
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (prefix === "ctrl-b"
      ? key === "b" || event.code === "KeyB"
      : key === " " || event.code === "Space");
  if (armedAt === null) {
    if (!isPrefix) return { armedAt: null, action: null };
    return event.repeat ? { armedAt: null, action: "ignore" } : { armedAt: now, action: "prefix" };
  }
  if (event.repeat || ["shift", "control", "alt", "meta", "altgraph"].includes(key)) {
    return { armedAt, action: "ignore" };
  }
  if (isPrefix) return { armedAt: null, action: "send-prefix" };
  const physical = event.code?.startsWith("Key") ? event.code.slice(3).toLowerCase() : "";
  const input = Object.hasOwn(commands, event.key) ? event.key : physical;
  const action =
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    (!event.shiftKey || event.key === '"' || event.key === "%" || event.key === "?") &&
    Object.hasOwn(commands, input)
      ? commands[input as keyof typeof commands]
      : "cancel";
  return { armedAt: action === "hints" ? armedAt : null, action };
}
