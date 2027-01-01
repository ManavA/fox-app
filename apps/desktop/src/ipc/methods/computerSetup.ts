import {
  DesktopComputerSetup,
  DesktopComputerSetupAction,
  MacPermissionId,
  MacPermissionStatus,
} from "@t3tools/contracts/computerControl";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ComputerName from "../../app/ComputerName.ts";
import * as ComputerSetup from "../../computerControl/ComputerSetup.ts";
import * as DesktopComputerHost from "../../computerControl/DesktopComputerHost.ts";
import * as MacPermissions from "../../permissions/MacPermissions.ts";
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

export const allowComputerControl = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.ALLOW_COMPUTER_CONTROL_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () =>
    Effect.flatMap(DesktopComputerHost.DesktopComputerHost, ({ allowFromPage }) => allowFromPage),
});

export const turnOffSuperAgent = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.TURN_OFF_SUPER_AGENT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () =>
    Effect.flatMap(
      DesktopComputerHost.DesktopComputerHost,
      ({ turnOffSuperAgent: turnOff }) => turnOff,
    ),
});

export const getComputerName = DesktopIpc.makeSyncIpcMethod({
  channel: IpcChannels.GET_COMPUTER_NAME_CHANNEL,
  result: Schema.String,
  handler: () => Effect.map(ComputerName.ComputerName, ({ current }) => current),
});

export const readMacPermissions = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.READ_MAC_PERMISSIONS_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(MacPermissionStatus),
  handler: () => Effect.flatMap(MacPermissions.MacPermissions, ({ read }) => read),
});

export const openMacPermissions = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_MAC_PERMISSIONS_CHANNEL,
  payload: Schema.NullOr(MacPermissionId),
  result: Schema.Boolean,
  handler: (start) =>
    Effect.flatMap(MacPermissions.MacPermissions, ({ openCard }) => openCard(start)),
});
