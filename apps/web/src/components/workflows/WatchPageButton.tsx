import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { EyeIcon } from "lucide-react";

import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useProjects } from "../../state/entities";
import { Button } from "../ui/button";

/** Opens a chat with the request written out: an agent finds the right part of the page and starts it. */
export function WatchPageButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const here = useProjects().find(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const project =
    defaultProjectRef?.environmentId === environmentId
      ? defaultProjectRef
      : here === undefined
        ? null
        : scopeProjectRef(here.environmentId, here.id);
  if (project === null) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      aria-label={gt`Watch a page`}
      onClick={() =>
        void handleNewThread(project, {
          prompt: gt`Watch this page with ${{ command: "`fox-app workflow watch`" }} and tell me when the price is below 50: https://`,
        })
      }
    >
      <EyeIcon />
      <span className="hidden sm:inline">
        <T>Watch a page</T>
      </span>
    </Button>
  );
}
