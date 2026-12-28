import { DesktopQuitActionSchema, DesktopQuitSettingSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as DesktopBackgroundService from "../../backend/DesktopBackgroundService.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const getQuitSetting = makeIpcMethod({
  channel: IpcChannels.GET_QUIT_SETTING_CHANNEL,
  payload: Schema.Void,
  result: DesktopQuitSettingSchema,
  handler: Effect.fn("desktop.ipc.quitAction.get")(function* () {
    const service = yield* DesktopBackgroundService.DesktopBackgroundService;
    const settings = yield* DesktopAppSettings.DesktopAppSettings;
    return {
      supported: service.supported,
      action: (yield* settings.get).quitAction,
      background: yield* Ref.get(service.joined),
    };
  }),
});

export const setQuitAction = makeIpcMethod({
  channel: IpcChannels.SET_QUIT_ACTION_CHANNEL,
  payload: DesktopQuitActionSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.quitAction.set")(function* (action) {
    const settings = yield* DesktopAppSettings.DesktopAppSettings;
    yield* settings.setQuitAction(action);
  }),
});
