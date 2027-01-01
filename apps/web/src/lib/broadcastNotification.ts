import { getClientSettings, isClientSettingsHydrated } from "../hooks/useSettings";
import { maskBroadcastPlainText } from "./broadcastRules";

/** The text a system notification may show: with Hide private details on, without what it hides. */
export const notificationText = (text: string) =>
  !isClientSettingsHydrated() || getClientSettings().broadcastMode
    ? maskBroadcastPlainText(text)
    : text;
