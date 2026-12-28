import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { isWindowsPlatform } from "~/lib/utils";
import { resolveLocalFilePath } from "../chat/folderDrop";
import { readFolderDropTarget, resolveBackendPath } from "../chat/localBackendPath";

function quoteForPosixShell(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

// PowerShell expands $ and ` inside double quotes, and cmd knows no single quotes.
function quoteForWindowsShell(path: string): string {
  if (/[$`]/.test(path)) return `'${path.replaceAll("'", "''")}'`;
  return /^[\w:\\./-]+$/.test(path) ? path : `"${path}"`;
}

/** Paths as arguments for the command line being typed, with room for the next one. */
export function quoteDroppedPaths(paths: readonly string[], shell: "posix" | "windows"): string {
  const quote = shell === "windows" ? quoteForWindowsShell : quoteForPosixShell;
  return paths.map((path) => `${quote(path)} `).join("");
}

/** Whether files dropped on a terminal have a path its shell can open. */
export function canDropFilesOnTerminal(environmentId: EnvironmentId): boolean {
  return (
    window.desktopBridge?.getPathForFile !== undefined &&
    // A forwarded address looks local but belongs to a computer without these files.
    readFolderDropTarget(environmentId, false) !== "remote"
  );
}

export async function droppedFilesAsArguments(
  environmentId: EnvironmentId,
  files: readonly File[],
): Promise<string> {
  const target = readFolderDropTarget(environmentId, false);
  const paths = await Promise.all(
    files.map((file) => {
      const path = resolveLocalFilePath(file, window.desktopBridge?.getPathForFile);
      return path === null ? null : resolveBackendPath(path, target);
    }),
  );
  return quoteDroppedPaths(
    paths.filter((path) => path !== null),
    target === "local" && isWindowsPlatform(navigator.platform) ? "windows" : "posix",
  );
}
