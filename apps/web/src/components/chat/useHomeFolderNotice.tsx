import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { useGT } from "gt-react";
import { AlertTriangleIcon } from "lucide-react";
import { useState } from "react";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Warns in a new chat whose folder holds the home folder, and with it the shell's start files. */
export function useHomeFolderNotice(
  folder: string | null,
  homeDirectory: string | undefined,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const [dismissedFolder, setDismissedFolder] = useState<string | null>(null);
  if (
    folder === null ||
    folder === dismissedFolder ||
    homeDirectory === undefined ||
    !isSameOrInsideProjectPath(folder, homeDirectory)
  ) {
    return null;
  }
  return {
    id: `home-folder:${folder}`,
    variant: "warning",
    icon: <AlertTriangleIcon />,
    title: gt`Your home folder is in this project, so agents can change files that run when you open a terminal.`,
    dismissLabel: gt`Dismiss home folder warning`,
    onDismiss: () => setDismissedFolder(folder),
  };
}
