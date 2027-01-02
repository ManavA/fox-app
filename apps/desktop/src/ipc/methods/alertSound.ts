import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopIpc from "../DesktopIpc.ts";
import { PLAY_ALERT_SOUND_CHANNEL } from "../channels.ts";

// A page that opens a sound output can make macOS ask for the microphone.
export const playAlertSound = DesktopIpc.makeIpcMethod({
  channel: PLAY_ALERT_SOUND_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: () =>
    Effect.map(HostProcess.Platform, (platform) => {
      if (
        platform !== "darwin" ||
        Electron.systemPreferences.getMediaAccessStatus("microphone") !== "not-determined"
      )
        return false;
      Electron.shell.beep();
      return true;
    }),
});
