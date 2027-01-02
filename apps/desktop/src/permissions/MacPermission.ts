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

/** From macOS 27.3 the lists take no icons, and the app goes in with the + below them. */
export function listsNeedPlus(systemVersion: string) {
  const [major = 0, minor = 0] = systemVersion.split(".").map(Number);
  return major > 27 || (major === 27 && minor >= 3);
}

/** Other words than the rest, for a list that works differently. */
interface CardSteps {
  /** Only where the address opens the overview, and not the page. */
  readonly choose?: string;
  readonly drag?: string;
  readonly plus?: string;
  /** Only where a sheet asks first whether the app may pass the protections of macOS. */
  readonly bypass?: string;
  readonly confirm?: string;
  readonly switch?: string;
}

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
  const [major = 0] = input.systemVersion.split(".").map(Number);
  const plus = listsNeedPlus(input.systemVersion);
  // Apple's own page names, which the person sees beside the card.
  const control =
    major < 27
      ? m(msg("Accessibility"))
      : plus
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
  const window = m(
    msg`Drag this icon into the window, or choose ${{ app: appName }} there and press the button that adds it`,
  );
  const disk = rows["full-disk-access"].name;
  const steps: Partial<
    Record<
      MacPermissionId,
      { listed?: true; titles?: ReadonlyArray<string>; path?: string; text: CardSteps }
    >
  > = plus
    ? {
        accessibility: {
          text: {
            drag: window,
            plus: m(
              msg`Press +, then choose ${{ app: appName }} under “Recently Requested”. Five points follow: press OK on each, and scroll down for the last ones. Your Mac password comes last`,
            ),
            bypass: m(msg("Press “Override System Protections”")),
            confirm: m(
              msg(
                "Read each point, press OK, then Allow. Scroll down for the last ones. Your Mac password comes last",
              ),
            ),
          },
        },
        "full-disk-access": {
          titles: [...new Set(["Full Disk Access", disk])],
          path: `${m(msg("Privacy & Security"))} > ${disk}`,
          text: {
            choose: m(
              msg`Open “${{ page: disk }}” in the list, then press + there and choose ${{ app: appName }}`,
            ),
            drag: window,
            plus: m(
              msg`Press +, then choose ${{ app: appName }}. Then press “Bypass System Protections”, read each point, press OK and press “Turn On Full Disk Access”`,
            ),
            bypass: m(msg("Press “Bypass System Protections”")),
            confirm: m(
              msg(
                "Read each point, press OK, then press “Turn On Full Disk Access”. Scroll down for the last ones. Your Mac password comes last",
              ),
            ),
          },
        },
        "screen-recording": {
          // Asking macOS puts the app into this list.
          listed: true,
          text: {
            drag: window,
            switch: m(
              msg`Turn on the switch for ${{ app: appName }}. Not there? Press + and choose it`,
            ),
          },
        },
      }
    : {};
  return {
    subject: input.subject,
    icon: input.icon,
    start: input.start,
    ...(input.focus === undefined ? {} : { focus: input.focus }),
    rows: (Object.keys(rows) as MacPermissionId[]).map((id) => ({
      id,
      ...rows[id],
      ...steps[id],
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
      part: m(
        msg`${{ app: appName }} may use only some apps. Press (i) beside ${{ app: appName }}, then turn on “Control Your Entire Mac and All Apps”`,
      ),
      missing: m(
        msg`${{ app: appName }} is not in the list yet. Press Grant again, which opens System Settings anew`,
      ),
      restart: m(msg`Already allowed? Restart ${{ app: appName }}`),
      ...(plus ? { openAgain: m(msg("Open again")) } : {}),
    },
  };
}

/** There while the permission card is open, so it outlives a restart that macOS asks for. */
export const PERMISSION_CARD_OPEN_FILE = "permission-card-open";
