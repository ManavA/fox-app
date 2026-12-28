import { DesktopQuickTerminalState } from "@t3tools/contracts/ipc";
import { ClientSettingsSchema, SnapShotKeyChord } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { applyLanguage } from "../../i18n/messages.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopSnapShot from "../../snapShot/DesktopSnapShot.ts";
import * as DesktopTray from "../../window/DesktopTray.ts";
import * as QuickTerminal from "../../window/QuickTerminal.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CLIENT_SETTINGS_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(ClientSettingsSchema),
  handler: Effect.fn("desktop.ipc.clientSettings.get")(function* () {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    return Option.getOrNull(yield* clientSettings.get);
  }),
});

export const setClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CLIENT_SETTINGS_CHANNEL,
  payload: ClientSettingsSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.clientSettings.set")(function* (settings) {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
    const tray = yield* DesktopTray.DesktopTray;
    yield* clientSettings.set(settings);
    yield* snapShot.configure(settings);
    yield* tray.configure(
      settings.keepRunningInTray,
      settings.attentionPanelEnabled,
      settings.attentionPanelShortcut,
    );
    yield* (yield* QuickTerminal.QuickTerminal).configure(settings.quickTerminalShortcut);
    yield* applyLanguage(settings.language);
  }),
});

export const setAttentionCount = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_ATTENTION_COUNT_CHANNEL,
  payload: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })),
  result: Schema.Void,
  handler: (count) =>
    Effect.flatMap(DesktopTray.DesktopTray, (tray) => tray.setAttentionCount(count)),
});

export const getAttentionShortcut = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_ATTENTION_SHORTCUT_CHANNEL,
  payload: Schema.Void,
  result: DesktopQuickTerminalState,
  handler: () => Effect.flatMap(DesktopTray.DesktopTray, (tray) => tray.shortcutState),
});

export const setAttentionShortcut = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_ATTENTION_SHORTCUT_CHANNEL,
  payload: Schema.NullOr(SnapShotKeyChord),
  result: DesktopQuickTerminalState,
  handler: (shortcut) =>
    Effect.flatMap(DesktopTray.DesktopTray, (tray) => tray.configureShortcut(shortcut)),
});
