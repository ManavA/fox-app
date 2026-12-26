interface AltMenuKeyInput {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly control: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
  readonly isAutoRepeat: boolean;
}

// A hidden title bar also hides the menu bar Alt would reveal off macOS, so a lone Alt tap
// opens the application menu instead. Any other key held with Alt, before or during, is a chord.
// `isLatest` turns false once the user presses a key, clicks or leaves the window after the tap.
export function makeAltMenuTap(open: (isLatest: () => boolean) => void) {
  const held = new Set<string>();
  let actions = 0;
  let armedCode: string | null = null;
  return {
    onKey(input: AltMenuKeyInput) {
      if (input.type === "keyDown") {
        actions += 1;
        if (input.isAutoRepeat) {
          // On refocus this can be the first evidence that a key is still down.
          held.add(input.code);
          if (input.code !== armedCode) armedCode = null;
          return;
        }
        const loneAlt =
          input.key === "Alt" && held.size === 0 && !input.control && !input.shift && !input.meta;
        armedCode = loneAlt ? input.code : null;
        held.add(input.code);
        return;
      }
      if (input.type !== "keyUp") return;
      held.delete(input.code);
      if (input.code === armedCode) {
        armedCode = null;
        const tapped = actions;
        open(() => actions === tapped);
      }
    },
    disarm() {
      actions += 1;
      armedCode = null;
    },
    // Key releases that happen while unfocused never arrive.
    reset() {
      actions += 1;
      armedCode = null;
      held.clear();
    },
  };
}

const FOCUS_CHECK_TIMEOUT_MS = 150;

// Mirrors isEditableFocused in apps/web/src/lib/editableFocus.ts, run in the page that got the tap.
const EDITABLE_FOCUS_CHECK = `(() => {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element?.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"]') != null;
})()`;

interface FocusCheckContents {
  readonly focusedFrame: { executeJavaScript(code: string): Promise<unknown> } | null;
}

// An Alt+<key> shortcut the compositor or OS keeps for another app (a dictation key, a launcher)
// reaches the window as a lone Alt tap. While a text field has focus, the menu would take the
// focus that app types or pastes into, so the tap leaves it alone there. A page that fails or
// does not answer in time counts as not typing, so the menu stays reachable.
export async function isTypingInPage(contents: FocusCheckContents): Promise<boolean> {
  const timedOut = Promise.withResolvers<false>();
  const timeout = AbortSignal.timeout(FOCUS_CHECK_TIMEOUT_MS);
  timeout.addEventListener("abort", () => timedOut.resolve(false), { once: true });
  try {
    // The frame, not the page: the field can be inside an iframe.
    const typing = contents.focusedFrame?.executeJavaScript(EDITABLE_FOCUS_CHECK);
    return (await Promise.race([typing, timedOut.promise])) === true;
  } catch {
    return false;
  }
}
