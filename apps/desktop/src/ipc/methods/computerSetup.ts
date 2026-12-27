import {
  DesktopComputerSetup,
  DesktopComputerSetupAction,
} from "@t3tools/contracts/computerControl";
import * as Schema from "effect/Schema";

import * as ComputerSetup from "../../computerControl/ComputerSetup.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

export const readComputerSetup = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.READ_COMPUTER_SETUP_CHANNEL,
  payload: Schema.Void,
  result: DesktopComputerSetup,
  handler: ComputerSetup.read,
});

export const runComputerSetup = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RUN_COMPUTER_SETUP_CHANNEL,
  payload: DesktopComputerSetupAction,
  result: Schema.Boolean,
  handler: ComputerSetup.run,
});
