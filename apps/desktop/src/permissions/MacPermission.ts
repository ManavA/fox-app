import type { MacPermissionId } from "@t3tools/contracts/computerControl";
import type { SystemSettingsPane } from "@t3tools/contracts/ipc";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

const privacyPage = (page: string) =>
  `x-apple.systempreferences:com.apple.preference.security?Privacy_${page}`;

export const MAC_PERMISSION_SETTINGS_URLS = {
  "screen-recording": privacyPage("ScreenCapture"),
  accessibility: privacyPage("Accessibility"),
  "full-disk-access": privacyPage("AllFiles"),
};

/** The pages that the app itself can open. No program can read or ask for the local network. */
export const MAC_SETTINGS_PAGES: Record<SystemSettingsPane, string> = {
  "full-disk-access": MAC_PERMISSION_SETTINGS_URLS["full-disk-access"],
  "local-network": privacyPage("LocalNetwork"),
};

export type MacPermission = keyof typeof MAC_PERMISSION_SETTINGS_URLS;

export type MacPermissionState = "granted" | "refused" | "unknown";
export type MacPermissionStates = Readonly<Record<MacPermissionId, MacPermissionState>>;

export const OPTIONAL_MAC_PERMISSIONS: ReadonlySet<MacPermissionId> = new Set(["microphone"]);

/** What the native permission card needs; `src/card/mod.rs` of the helper reads it. */
export function macPermissionCardSetup(input: {
  /** The app that goes into the lists of System Settings. */
  readonly subject: string;
  readonly appId: string;
  /** The name that System Settings shows for it. */
  readonly appName: string;
  readonly icon: string;
  readonly systemVersion: string;
  readonly states: MacPermissionStates;
  readonly start: MacPermissionId | null;
  readonly focus?: MacPermissionId | undefined;
}) {
  const { appName } = input;
  const [major = 0, minor = 0] = input.systemVersion.split(".").map(Number);
  // Apple's own page names, which the person sees beside the card.
  const control =
    major < 27
      ? m(msg("Accessibility"))
      : major > 27 || minor >= 3
        ? m(msg("System & App Protection Override"))
        : m(msg("Device Control and Data Access"));
  // The screen comes last, because macOS offers to quit Fox for it.
  const rows: Record<
    MacPermissionId,
    { source: string; name: string; purpose: string; symbol: string; page: string }
  > = {
    accessibility: {
      source: "accessibility",
      name: control,
      purpose: m(msg("Agents can click and type in your apps.")),
      symbol: "accessibility",
      page: MAC_PERMISSION_SETTINGS_URLS.accessibility,
    },
    notifications: {
      source: "app",
      name: m(msg("Notifications")),
      purpose: m(msg("Fox tells you when an agent needs you or has a new result.")),
      symbol: "bell.badge",
      page: `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${input.appId}`,
    },
    "full-disk-access": {
      source: "disk",
      name: m(msg("Full Disk Access")),
      purpose: m(msg("Agents can read folders that macOS protects, without a question each time.")),
      symbol: "internaldrive",
      page: MAC_PERMISSION_SETTINGS_URLS["full-disk-access"],
    },
    microphone: {
      source: "app",
      name: m(msg("Microphone")),
      purpose: m(msg("Only for dictation. You can leave this out.")),
      symbol: "mic",
      page: privacyPage("Microphone"),
    },
    "screen-recording": {
      source: "screen",
      name: major >= 15 ? m(msg("Screen & System Audio Recording")) : m(msg("Screen Recording")),
      purpose: m(
        msg`Agents can see the app they work in. If macOS asks to quit ${{ app: appName }}, choose Later.`,
      ),
      symbol: "rectangle.dashed.badge.record",
      page: MAC_PERMISSION_SETTINGS_URLS["screen-recording"],
    },
  };
  return {
    subject: input.subject,
    icon: input.icon,
    start: input.start,
    ...(input.focus === undefined ? {} : { focus: input.focus }),
    rows: (Object.keys(rows) as MacPermissionId[]).map((id) => ({
      id,
      ...rows[id],
      granted: input.states[id] === "granted",
      refused: input.states[id] === "refused",
      optional: OPTIONAL_MAC_PERMISSIONS.has(id),
    })),
    text: {
      title: m(msg`Allow ${{ app: appName }} on this Mac`),
      grant: m(msg("Grant")),
      notNow: m(msg("Not now")),
      granted: m(msg("Granted")),
      drag: m(msg("Drag this icon into the list")),
      plus: m(msg("Press + below the list, then drag this icon into the window that opens")),
      add: m(msg`Now press the button in that window to add ${{ app: appName }}`),
      confirm: m(
        msg`Enter your password if macOS asks, then check that the switch of ${{ app: appName }} is on`,
      ),
      answer: m(msg`Allow ${{ app: appName }} in the question from macOS`),
      switch: m(msg`Turn on the switch for ${{ app: appName }} in System Settings`),
      restart: m(msg`Is the switch on? Restart ${{ app: appName }}`),
    },
  };
}

/** There while the permission card is open, so it outlives a restart that macOS asks for. */
export const PERMISSION_CARD_OPEN_FILE = "permission-card-open";
