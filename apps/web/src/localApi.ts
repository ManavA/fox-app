import type {
  ConfirmDialogOptions,
  ContextMenuItem,
  ContextMenuSource,
  LocalApi,
} from "@t3tools/contracts/ipc";
import { ClientSettingsSchema } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";

import { isWebUrl } from "@t3tools/shared/url";
import { requestConfirmDialog } from "./confirmDialog";
import { dismissContextMenu, showContextMenuFallback } from "./contextMenuFallback";
import { readBrowserClientSettings, writeBrowserClientSettings } from "./clientPersistenceStorage";

const decodeClientSettings = Schema.decodeSync(ClientSettingsSchema);
let cachedApi: LocalApi | undefined;

export function createLocalApi(): LocalApi {
  return {
    dialogs: {
      pickFolder: async (options) => {
        if (!window.desktopBridge) return null;
        return window.desktopBridge.pickFolder(options);
      },
      confirm: async (message, options?: ConfirmDialogOptions) => {
        return requestConfirmDialog(message, options) ?? false;
      },
    },
    shell: {
      openExternal: async (url) => {
        const m = await getMessages();
        if (window.desktopBridge) {
          const opened = await window.desktopBridge.openExternal(url);
          if (!opened) {
            throw new Error(m(msg("Unable to open link.")));
          }
          return;
        }

        if (!isWebUrl(url)) throw new Error(m(msg("Unable to open link.")));
        // `noopener` makes open() return null even on success, so open a blank tab to detect a
        // blocked pop-up, then navigate it through a `noreferrer` link to keep our origin private.
        const opened = window.open("", "_blank");
        if (!opened) throw new Error(m(msg("Unable to open link.")));
        opened.opener = null;
        const link = opened.document.createElement("a");
        link.href = url;
        link.rel = "noreferrer";
        opened.document.body.append(link);
        link.click();
      },
      openSystemSettings: async (pane) => {
        const m = await getMessages();
        if (!window.desktopBridge) {
          throw new Error(m(msg("Unable to open System Settings.")));
        }
        const opened = await window.desktopBridge.openSystemSettings(pane);
        if (!opened) {
          throw new Error(m(msg("Unable to open System Settings.")));
        }
      },
    },
    contextMenu: {
      show: async <T extends string>(
        items: readonly ContextMenuItem<T>[],
        position?: { x: number; y: number },
        source?: ContextMenuSource,
        options?: Parameters<LocalApi["contextMenu"]["show"]>[3],
      ): Promise<T | null> => {
        const desktop = window.desktopBridge;
        if (
          desktop &&
          (desktop.getClientPlatform() === "darwin") === (options?.nativeOnMac === true)
        ) {
          return desktop.showContextMenu(items, position, source) as Promise<T | null>;
        }
        return showContextMenuFallback(
          items,
          position,
          source,
          await getMessages(),
          options?.minWidth,
        );
      },
      close: async () => {
        dismissContextMenu();
      },
    },
    persistence: {
      getClientSettings: async () => {
        if (window.desktopBridge) {
          const settings = await window.desktopBridge.getClientSettings();
          return settings === null ? null : decodeClientSettings(settings);
        }
        return readBrowserClientSettings();
      },
      setClientSettings: async (settings) => {
        if (window.desktopBridge) {
          return window.desktopBridge.setClientSettings({
            ...settings,
            monospaceChat: settings.look !== "standard",
          });
        }
        writeBrowserClientSettings(settings);
      },
    },
  };
}

export function readLocalApi(): LocalApi | undefined {
  if (typeof window === "undefined") return undefined;
  if (cachedApi) return cachedApi;

  cachedApi = createLocalApi();
  return cachedApi;
}

export function ensureLocalApi(): LocalApi {
  const api = readLocalApi();
  if (!api) {
    throw new Error("Local API not found");
  }
  return api;
}
