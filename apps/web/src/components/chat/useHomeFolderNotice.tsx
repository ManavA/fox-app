import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { AlertTriangleIcon } from "lucide-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const DISMISSED_KEY = "t3code:home-folder-notice-dismissed";
const NONE: ReadonlyArray<string> = [];
const ProjectKeys = Schema.Array(Schema.String);

/** Warns in a new chat whose folder holds the home folder, and with it the shell's start files. */
export function useHomeFolderNotice(
  project: ScopedProjectRef | null,
  folder: string | null,
  homeDirectory: string | undefined,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const [dismissed, setDismissed] = useLocalStorage(DISMISSED_KEY, NONE, ProjectKeys);
  const key = project && scopedProjectKey(project);
  if (
    key === null ||
    folder === null ||
    dismissed.includes(key) ||
    homeDirectory === undefined ||
    !isSameOrInsideProjectPath(folder, homeDirectory)
  ) {
    return null;
  }
  return {
    id: `home-folder:${key}`,
    variant: "warning",
    icon: <AlertTriangleIcon />,
    title: gt`Your home folder is in this project, so agents can change files that run when you open a terminal.`,
    dismissLabel: gt`Dismiss home folder warning`,
    onDismiss: () => setDismissed((current) => [...current, key]),
  };
}
