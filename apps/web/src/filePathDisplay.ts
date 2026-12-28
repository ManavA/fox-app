import {
  stripSlashPrefixedWindowsDrive,
  isHostPath,
  isWindowsAbsolutePath,
} from "@t3tools/shared/path";
import { formatFilePathPosition, splitFilePathPosition } from "@t3tools/shared/fileLinks";

function normalizePathSeparators(path: string): string {
  return path.replaceAll("\\", "/");
}

function stripRelativePrefixes(path: string): string {
  return path.replace(/^\.\/+/, "").replace(/^\/+/, "");
}

export function formatWorkspaceRelativePath(
  pathWithPosition: string,
  workspaceRoot: string | undefined,
  showWorkspaceName = true,
): string {
  const position = splitFilePathPosition(pathWithPosition);
  // A POSIX file name may contain `\`, so only Windows roots fold it into a separator.
  const windows =
    !workspaceRoot ||
    isWindowsAbsolutePath(stripSlashPrefixedWindowsDrive(workspaceRoot)) ||
    workspaceRoot.startsWith("//");
  const normalize = (path: string) =>
    windows ? stripSlashPrefixedWindowsDrive(normalizePathSeparators(path)) : path;
  const normalizedPath = normalize(position.path);

  let displayPath = normalizedPath;
  if (workspaceRoot) {
    const normalizedWorkspaceRoot = normalize(workspaceRoot).replace(/\/+$/, "");
    const workspaceLabel = normalizedWorkspaceRoot.split("/").pop() ?? "";
    const pathForCompare = windows ? normalizedPath.toLowerCase() : normalizedPath;
    const workspaceForCompare = windows
      ? normalizedWorkspaceRoot.toLowerCase()
      : normalizedWorkspaceRoot;
    const workspaceWithSeparator = `${workspaceForCompare}/`;
    const workspaceLabelWithSeparator = `${windows ? workspaceLabel.toLowerCase() : workspaceLabel}/`;

    if (pathForCompare === workspaceForCompare) {
      displayPath = showWorkspaceName ? workspaceLabel : ".";
    } else if (pathForCompare.startsWith(workspaceWithSeparator)) {
      const relativeSuffix = normalizedPath.slice(normalizedWorkspaceRoot.length + 1);
      displayPath = showWorkspaceName ? `${workspaceLabel}/${relativeSuffix}` : relativeSuffix;
    } else if (!isHostPath(normalizedPath)) {
      const relativePath = stripRelativePrefixes(normalizedPath);
      const hasWorkspaceName = (windows ? relativePath.toLowerCase() : relativePath).startsWith(
        workspaceLabelWithSeparator,
      );
      displayPath = hasWorkspaceName
        ? showWorkspaceName
          ? relativePath
          : relativePath.slice(workspaceLabelWithSeparator.length)
        : showWorkspaceName
          ? `${workspaceLabel}/${relativePath}`
          : relativePath;
    }
  }

  return formatFilePathPosition({ ...position, path: displayPath });
}
