import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";

import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { readHostEnvironmentId } from "../../state/primaryEnvironment";
import { readPreparedConnection } from "../../state/session";
import { type FolderDropTarget, folderDropTarget } from "./folderDrop";

/** Whether an environment can open a path of this computer. See `folderDropTarget`. */
export function readFolderDropTarget(
  environmentId: EnvironmentId,
  trustSavedLoopback = true,
): FolderDropTarget {
  return folderDropTarget({
    trustSavedLoopback,
    localEnvironmentDisabled: isLocalEnvironmentDisabled(),
    environmentId,
    primaryEnvironmentId: readPrimaryEnvironmentId(),
    hostEnvironmentId: readHostEnvironmentId(),
    connection: readPreparedConnection(environmentId),
    isDesktopRenderer: window.desktopBridge !== undefined,
    primaryRunsInWsl:
      window.desktopBridge
        ?.getLocalEnvironmentBootstraps()
        .some(
          (bootstrap) =>
            bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID &&
            typeof bootstrap.runningDistro === "string",
        ) === true,
  });
}

/** A path of this computer as the environment's server knows it. Null when WSL cannot see it. */
export async function resolveBackendPath(
  path: string,
  target: FolderDropTarget,
): Promise<string | null> {
  if (typeof target === "string") return path;
  const converted = await window.desktopBridge
    ?.toLocalBackendPath(target.wslBackendId, path)
    .catch(() => null);
  return typeof converted === "string" && converted.length > 0 ? converted : null;
}
