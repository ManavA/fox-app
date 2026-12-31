import { askDirection, askWords } from "@t3tools/shared/askWords";
import {
  type ClientSettings,
  type ClientSettingsPatch,
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MAX_PROMPT_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  MIN_PROMPT_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
} from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-react";

import { CHAT_DETAIL_LABELS } from "../chat/chatDetailLabels";

import type { SettingsSearchItemId } from "../settings/settingsSearch";

type KeysOf<T> = {
  [Key in keyof ClientSettings]-?: ClientSettings[Key] extends T ? Key : never;
}[keyof ClientSettings];

interface Choice {
  readonly value: string;
  readonly label: string | Msg;
  /** Words that name this choice in a request. */
  readonly words: string;
}

export type AskSettingControl =
  | { readonly kind: "switch"; readonly key: KeysOf<boolean> }
  | {
      readonly kind: "size";
      readonly key: KeysOf<number>;
      readonly least: number;
      readonly most: number;
    }
  | {
      readonly kind: "choice";
      readonly keys: ReadonlyArray<keyof ClientSettings>;
      readonly choices: ReadonlyArray<Choice>;
      /** For requests whose words mean another choice together than one by one. */
      readonly read?: (query: string) => string | null;
    };

const toggle = (key: KeysOf<boolean>): AskSettingControl => ({ kind: "switch", key });
const size = (key: KeysOf<number>, least: number, most: number): AskSettingControl => ({
  kind: "size",
  key,
  least,
  most,
});
const choice = (
  keys: ReadonlyArray<keyof ClientSettings>,
  choices: ReadonlyArray<Choice>,
  read?: (query: string) => string | null,
): AskSettingControl => ({ kind: "choice", keys, choices, ...(read ? { read } : {}) });

/** "Sound off" keeps the notifications and takes their sound. */
function readAlertMode(query: string): string | null {
  const asked = askDirection(query);
  if (/\b(?:sounds?|noises?|beep\w*|ton|t[oö]ne)\b/iu.test(query)) {
    return asked === false ? "quiet" : asked === true ? "sound" : null;
  }
  return asked === false ? "off" : null;
}

/** Settings of this client that a row can change by itself; the others open their page. */
const CONTROLS = {
  "interface-font": size("fontSizeInterface", MIN_INTERFACE_FONT_SIZE, MAX_INTERFACE_FONT_SIZE),
  "prompt-font": size("fontSizePrompt", MIN_PROMPT_FONT_SIZE, MAX_PROMPT_FONT_SIZE),
  "code-font": size("fontSizeCode", MIN_CODE_FONT_SIZE, MAX_CODE_FONT_SIZE),
  "terminal-font": size("fontSizeTerminal", MIN_TERMINAL_FONT_SIZE, MAX_TERMINAL_FONT_SIZE),
  "thread-notifications": choice(
    ["needsYouAlert", "doneAlert", "failedAlert"],
    [
      { value: "off", label: msg("Off"), words: "" },
      { value: "quiet", label: msg("Quiet"), words: "silent quiet leise" },
      { value: "sound", label: msg("Sound"), words: "loud laut" },
    ],
    readAlertMode,
  ),
  "time-format": choice(
    ["timestampFormat"],
    [
      { value: "locale", label: msg("System default"), words: "system default" },
      { value: "12-hour", label: msg("12-hour"), words: "12 am pm" },
      { value: "24-hour", label: msg("24-hour"), words: "24 military" },
    ],
  ),
  "diff-layout": choice(
    ["diffLayout"],
    [
      { value: "stacked", label: msg("Stacked"), words: "stacked one column under" },
      { value: "split", label: msg("Split"), words: "side split two columns nebeneinander" },
    ],
  ),
  "chat-width": choice(
    ["chatWidth"],
    [
      { value: "comfortable", label: msg("Comfortable"), words: "narrow comfortable narrower" },
      { value: "wide", label: msg("Wide"), words: "wide" },
      { value: "full", label: msg("Full"), words: "full whole entire" },
    ],
  ),
  "chat-detail": choice(
    ["chatDetail"],
    [
      {
        value: "brief",
        label: CHAT_DETAIL_LABELS.brief,
        words: "answer first less brief only short hide weniger nur",
      },
      { value: "normal", label: CHAT_DETAIL_LABELS.normal, words: "every step normal" },
      {
        value: "everything",
        label: CHAT_DETAIL_LABELS.everything,
        words: "full output everything all more alles mehr",
      },
    ],
  ),
  "send-shortcut": choice(
    ["sendShortcut"],
    [
      { value: "enter", label: msg("Enter"), words: "" },
      {
        value: "mod-enter-multiline",
        label: msg("Ctrl or Cmd+Enter for several lines"),
        words: "several multiline",
      },
      {
        value: "mod-enter",
        label: msg("Ctrl or Cmd+Enter"),
        words: "ctrl cmd command control strg line newline early",
      },
    ],
  ),
  "follow-up-behavior": choice(
    ["followUpBehavior"],
    [
      { value: "queue", label: msg("Queue"), words: "queue wait" },
      { value: "steer", label: msg("Steer"), words: "steer interrupt" },
    ],
  ),
  "diff-color-scheme": choice(
    ["diffColorScheme"],
    [
      { value: "red-green", label: msg("Red and green"), words: "" },
      { value: "blue-orange", label: msg("Blue and orange"), words: "blue orange blind" },
    ],
  ),
  "browser-link-target": choice(
    ["browserLinkTarget"],
    [
      { value: "system", label: msg("System browser"), words: "chrome safari firefox own system" },
      { value: "app", label: msg("Fox"), words: "fox here app" },
    ],
  ),
  "in-app-notifications": toggle("inAppNotificationsEnabled"),
  "host-request-notifications": toggle("hostRequestNotificationsEnabled"),
  "attention-panel": toggle("attentionPanelEnabled"),
  "usage-limits-show-used": toggle("usageLimitsShowUsed"),
  "browser-recording-key-presses": toggle("browserRecordingShowKeyPresses"),
  "browser-recording-mouse-presses": toggle("browserRecordingShowMousePresses"),
  "browser-auto-show-floating-preview": toggle("browserAutoShowFloatingPreview"),
  "keep-running-in-tray": toggle("keepRunningInTray"),
  "archive-confirmation": toggle("confirmThreadArchive"),
  "terminal-close-confirmation": toggle("confirmTerminalClose"),
  "terminal-paste-confirmation": toggle("confirmTerminalPaste"),
  "delete-confirmation": toggle("confirmThreadDelete"),
  "unpin-confirmation": toggle("confirmThreadUnpin"),
  "hide-whitespace-changes": toggle("diffIgnoreWhitespace"),
  "terminal-readable-colors": toggle("terminalReadableColors"),
  "font-smoothing": toggle("fontSmoothing"),
  "shared-panel-width": toggle("sharedPanelWidth"),
  "pull-request-links-open-in-app": toggle("pullRequestLinksOpenInApp"),
  "composer-rich-text": toggle("composerRichTextEnabled"),
  "proactive-panels": toggle("proactivePanelsEnabled"),
  "skills-in-slash-menu": toggle("showSkillsInSlashMenu"),
  "boring-sidebar": toggle("boringSidebarEnabled"),
  "agents-by-state": toggle("sidebarAgentsByState"),
  "boring-sidebar-multiline": toggle("boringSidebarMultilineRows"),
  "thread-popout-windows": toggle("threadPopoutWindowsEnabled"),
  "fold-background-updates": toggle("foldBackgroundUpdates"),
  "open-threads-at-last-user-message": toggle("openThreadsAtLastUserMessage"),
  "screen-reader-window-title": toggle("screenReaderWindowTitle"),
  "working-shelf": toggle("sidebarWorkingShelfEnabled"),
  "thread-group-tint": toggle("sidebarThreadGroupTint"),
  "speech-translate-to-english": toggle("speechTranslateToEnglish"),
  "speech-silence-filtering": toggle("speechSilenceFiltering"),
  "speech-streaming": toggle("speechStreaming"),
  "remove-filler-words": toggle("speechRemoveFillerWords"),
  "snap-shot-enabled": toggle("snapShotEnabled"),
  "snap-shot-accessibility": toggle("snapShotIncludeAccessibility"),
  "snap-shot-sound": toggle("snapShotPlaySound"),
  "snap-shot-flash": toggle("snapShotFlash"),
  "snap-shot-animations": toggle("snapShotAnimations"),
  "word-wrap": toggle("wordWrap"),
  "broadcast-mode": toggle("broadcastMode"),
  "math-rendering": toggle("mathRenderingEnabled"),
  "load-balancing": toggle("loadBalancingEnabled"),
} satisfies Partial<Record<SettingsSearchItemId, AskSettingControl>>;
export const ASK_SETTING_CONTROLS: Readonly<Record<string, AskSettingControl>> = CONTROLS;

// "Stop asking" and "do not send" name the state; for these, "ignore" and "hide" mean on.
const ON_WHEN_HIDDEN = new Set(["hide-whitespace-changes", "remove-filler-words"]);

export type AskSettingState =
  | { readonly kind: "switch"; readonly on: boolean; readonly next: boolean }
  | { readonly kind: "size"; readonly value: number; readonly next: number }
  | {
      readonly kind: "choice";
      readonly value: string | null;
      /** The one choice the request names, when it names one. */
      readonly named: string | null;
    };

const SMALLER =
  /\b(?:small|smaller|tiny|tinier|less|reduce|shrink|kleiner|kleine|pequena|petite?)\b/iu;

/** What a setting is now, and what the request asks it to become. */
export function readAskSetting(
  id: string,
  control: AskSettingControl,
  settings: ClientSettings,
  query: string,
): AskSettingState {
  switch (control.kind) {
    case "switch": {
      const on = settings[control.key];
      const asked = askDirection(query);
      const wanted =
        ON_WHEN_HIDDEN.has(id) && asked !== null ? /\boff\b/iu.test(query) === false : asked;
      return { kind: "switch", on, next: wanted ?? !on };
    }
    case "size": {
      const value = settings[control.key];
      const tooSmall = /\btoo small\b|zu klein/iu.test(query);
      const step = SMALLER.test(query) && !tooSmall ? -1 : 1;
      return {
        kind: "size",
        value,
        next: Math.min(control.most, Math.max(control.least, value + step)),
      };
    }
    case "choice": {
      const values = new Set(control.keys.map((key) => String(settings[key])));
      const asked = new Set(askWords(query).map(({ word }) => word));
      const scores = control.choices.map(({ value, words }) => ({
        value,
        hits: words.split(" ").filter((word) => word !== "" && asked.has(word)).length,
      }));
      const best = Math.max(...scores.map(({ hits }) => hits));
      const leading = scores.filter(({ hits }) => hits === best);
      return {
        kind: "choice",
        value: values.size === 1 ? [...values][0]! : null,
        named:
          control.read?.(query) ?? (best > 0 && leading.length === 1 ? leading[0]!.value : null),
      };
    }
  }
}

export function askSettingPatch(
  control: AskSettingControl,
  value: boolean | number | string,
): ClientSettingsPatch {
  const keys = control.kind === "choice" ? control.keys : [control.key];
  return Object.fromEntries(keys.map((key) => [key, value])) as ClientSettingsPatch;
}
