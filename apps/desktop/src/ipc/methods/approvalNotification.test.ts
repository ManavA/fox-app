import * as NodeEvents from "node:events";
import * as Effect from "effect/Effect";
import { it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";
import * as DesktopIpc from "../DesktopIpc.ts";
import { SHOW_APPROVAL_NOTIFICATION_CHANNEL } from "../channels.ts";
import { installApprovalNotification } from "./approvalNotification.ts";

const native = vi.hoisted(() => ({
  sender: null as unknown as NodeEvents.EventEmitter & { id: number },
  notification: null as NodeEvents.EventEmitter | null,
  shown: (_options: Electron.NotificationConstructorOptions) => {},
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The test delivers native toast events on a runner without a notification center.
vi.mock("electron", () => ({
  webContents: { fromId: () => native.sender },
  Notification: class extends NodeEvents.EventEmitter {
    static isSupported = () => true;
    readonly options: Electron.NotificationConstructorOptions;
    constructor(options: Electron.NotificationConstructorOptions) {
      super();
      this.options = options;
    }
    show() {
      native.notification = this;
      native.shown(this.options);
    }
    close() {}
  },
}));

it.effect("accepts an Action Center button after the Windows banner times out", () =>
  Effect.gen(function* () {
    native.sender = Object.assign(new NodeEvents.EventEmitter(), { id: 1 });
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    yield* installApprovalNotification().pipe(
      Effect.provide(
        DesktopIpc.layerTest({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: () => {},
          on: () => {},
        }),
      ),
    );
    const shown = new Promise<Electron.NotificationConstructorOptions>((resolve) => {
      native.shown = resolve;
    });
    const result = invoke.get(SHOW_APPROVAL_NOTIFICATION_CHANNEL)!(
      { sender: native.sender },
      {
        id: "approval",
        title: "Chat",
        body: "pwd",
        project: "Build tools",
        directory: "/workspace",
        approveLabel: "Approve",
        denyLabel: "Deny",
      },
    );
    expect((yield* Effect.promise(() => shown)).body).toBe("pwd\nBuild tools · /workspace");
    native.notification!.emit("close", { reason: "timedOut" });
    native.notification!.emit("action", { actionIndex: 0 });
    expect(yield* Effect.promise(() => Promise.resolve(result))).toBe("accept");
  }),
);
