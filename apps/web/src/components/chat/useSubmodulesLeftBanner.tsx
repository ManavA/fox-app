import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react";
import { FolderGit2Icon } from "lucide-react";
import { useState } from "react";

import { CommandBlock } from "../CommandBlock";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** After a rewind that left submodules as they were: which ones, and how to restore them by hand. */
export function useSubmodulesLeftBanner(
  unrestored: OrchestrationV2AppThread["rollbackUnrestored"],
): ComposerBannerStackItem | null {
  const gt = useGT();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const submodules = unrestored?.submodules ?? [];
  if (!unrestored || submodules.length === 0 || dismissed === unrestored.requestId) return null;
  const names = submodules.map((submodule) => submodule.path).join(", ");
  const commands = submodules.flatMap(({ command }) => (command === null ? [] : [command]));
  return {
    id: `submodules-left:${unrestored.requestId}`,
    variant: "warning",
    icon: <FolderGit2Icon />,
    title: gt`Submodules were not rewound`,
    description:
      commands.length === 0
        ? gt`These still have their changes: ${{ names }}. Check them yourself.`
        : gt`These still have their changes: ${{ names }}. To undo them, first stop every agent in this folder, then run this in a terminal. Files added since then stay.`,
    children:
      commands.length === 0 ? undefined : (
        <div className="flex flex-col gap-1.5">
          {commands.map((command) => (
            <CommandBlock key={command} command={command} />
          ))}
        </div>
      ),
    onDismiss: () => setDismissed(unrestored.requestId),
  };
}
