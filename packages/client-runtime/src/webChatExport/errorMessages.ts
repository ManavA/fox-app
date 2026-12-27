import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { WebChatExportErrorCode } from "./error.ts";

const MESSAGES: Record<WebChatExportErrorCode, string> = {
  "not-an-export": msg(
    "No chats found. Choose the .zip file from ChatGPT or Claude, or the conversations.json inside it.",
  ),
  "manifest-only": msg(
    "This file only lists links to your data. Open the links in it while signed in to Claude, then choose the .zip files you get.",
  ),
  damaged: msg("This file is damaged or did not finish downloading. Download it again."),
  "too-large": msg("This file unpacks to more data than a chat export holds, so it was not read."),
  encrypted: msg("This .zip file has a password. Unzip it first, then choose conversations.json."),
};

export function webChatExportErrorText(code: WebChatExportErrorCode, resolve: M = mSource): string {
  return resolve(MESSAGES[code]);
}
