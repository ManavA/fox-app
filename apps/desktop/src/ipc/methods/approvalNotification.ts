import {
  DesktopApprovalNotification,
  DesktopApprovalNotificationResult,
} from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import * as DesktopIpc from "../DesktopIpc.ts";
import {
  CLOSE_APPROVAL_NOTIFICATION_CHANNEL,
  SHOW_APPROVAL_NOTIFICATION_CHANNEL,
} from "../channels.ts";

export const installApprovalNotification = Effect.fn("desktop.ipc.installApprovalNotification")(
  function* () {
    const ipc = yield* DesktopIpc.DesktopIpc;
    const active = new Map<string, () => void>();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const close of active.values()) close();
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: SHOW_APPROVAL_NOTIFICATION_CHANNEL,
        payload: DesktopApprovalNotification,
        result: DesktopApprovalNotificationResult,
        handler: ({ id, title, body, project, directory, approveLabel, denyLabel }, event) =>
          Effect.callback<typeof DesktopApprovalNotificationResult.Type>((resume) => {
            const sender = event && Electron.webContents.fromId(event.sender.id);
            if (!sender || !Electron.Notification.isSupported()) {
              resume(Effect.succeed("unavailable"));
              return;
            }
            const key = `${sender.id}:${id}`;
            active.get(key)?.();
            try {
              const notification = new Electron.Notification({
                title,
                body: `${body}\n${project ? `${project} · ` : ""}${directory}`,
                silent: true,
                actions: [
                  { type: "button", text: approveLabel },
                  { type: "button", text: denyLabel },
                ],
              });
              const finish = (result: typeof DesktopApprovalNotificationResult.Type) => {
                if (active.get(key) !== close) return;
                active.delete(key);
                sender.removeListener("destroyed", close);
                notification.removeAllListeners();
                if (result !== "closed") notification.close();
                resume(Effect.succeed(result));
              };
              const close = () => {
                finish("closed");
                notification.close();
              };
              active.set(key, close);
              sender.once("destroyed", close);
              notification.on("action", ({ actionIndex }) => {
                if (actionIndex === 0) finish("accept");
                if (actionIndex === 1) finish("decline");
              });
              notification.on("click", () => finish("open"));
              // Windows can keep the toast actionable in Action Center after this event.
              notification.on("close", ({ reason }) => {
                if (reason !== "timedOut") finish("closed");
              });
              notification.on("failed", () => finish("unavailable"));
              try {
                notification.show();
              } catch {
                finish("unavailable");
              }
              return Effect.sync(close);
            } catch {
              resume(Effect.succeed("unavailable"));
            }
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: CLOSE_APPROVAL_NOTIFICATION_CHANNEL,
        payload: Schema.String,
        result: Schema.Void,
        handler: (id, event) => Effect.sync(() => active.get(`${event?.sender.id}:${id}`)?.()),
      }),
    );
  },
);
