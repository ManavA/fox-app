import { DesktopQuickTerminalState } from "@t3tools/contracts/ipc";
import { SnapShotKeyChord } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as QuickTerminal from "../../window/QuickTerminal.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getQuickTerminalState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_QUICK_TERMINAL_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopQuickTerminalState,
  handler: Effect.fn("desktop.ipc.quickTerminal.state")(function* () {
    return yield* (yield* QuickTerminal.QuickTerminal).state;
  }),
});

export const setQuickTerminalShortcut = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_QUICK_TERMINAL_SHORTCUT_CHANNEL,
  payload: Schema.NullOr(SnapShotKeyChord),
  result: DesktopQuickTerminalState,
  handler: Effect.fn("desktop.ipc.quickTerminal.setShortcut")(function* (shortcut) {
    return yield* (yield* QuickTerminal.QuickTerminal).configure(shortcut);
  }),
});

export const showQuickTerminal = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SHOW_QUICK_TERMINAL_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.quickTerminal.show")(function* (shown) {
    yield* (yield* DesktopWindow.DesktopWindow).showQuickTerminal(shown);
  }),
});
