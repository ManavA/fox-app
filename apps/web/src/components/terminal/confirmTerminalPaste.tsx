import { getMessages, msg } from "gt-react";

import { requestConfirmDialog } from "~/confirmDialog";
import { getClientSettings } from "~/hooks/useSettings";

const MAX_PREVIEW_LENGTH = 2_000;

/** Shows control characters as their picture symbols, so the preview hides nothing. */
function visibleText(text: string): string {
  return text
    .slice(0, MAX_PREVIEW_LENGTH)
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cc}\n\t]/gu, (character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 ? String.fromCharCode(0x2400 + code) : code === 0x7f ? "\u2421" : "\uFFFD";
    })
    .replace(/\p{Cf}/gu, "\uFFFD");
}

/** Asks before a paste that the program in the terminal could run line by line. */
export async function confirmTerminalPaste(text: string, view: Window): Promise<boolean> {
  if (!getClientSettings().confirmTerminalPaste) return true;
  const m = await getMessages();
  const isCut = text.length > MAX_PREVIEW_LENGTH;
  const answer = requestConfirmDialog(
    [
      m(msg("Paste this text into the terminal?")),
      m(
        msg(
          "It has line breaks or control characters, and the program may run each line as you paste.",
        ),
      ),
    ].join("\n"),
    {
      confirmLabel: m(msg("Paste")),
      initialFocus: "confirm",
      details: (
        <pre className="rounded-md bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap">
          {visibleText(text)}
          {isCut ? "…" : null}
        </pre>
      ),
    },
    view,
  );
  return (await answer) ?? false;
}
