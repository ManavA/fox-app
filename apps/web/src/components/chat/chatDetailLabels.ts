import { msg } from "gt-react";

export const CHAT_DETAIL_LABELS = {
  brief: msg({ context: "how much of the agent's work a chat shows" })`Answer first`,
  normal: msg({ context: "how much of the agent's work a chat shows" })`Every step`,
  everything: msg({ context: "how much of the agent's work a chat shows" })`Full output`,
} as const;
