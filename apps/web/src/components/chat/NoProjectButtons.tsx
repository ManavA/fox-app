import { T } from "gt-react";

import { Button } from "../ui/button";

/** The ways to start while there is no project. */
export function NoProjectButtons({
  onNewProject,
  onOpenFolder,
  onStartWithoutProject,
}: {
  readonly onNewProject: (() => void) | null;
  readonly onOpenFolder: () => void;
  readonly onStartWithoutProject: (() => void) | null;
}) {
  return (
    <div className="pointer-events-auto mt-4 flex flex-wrap items-center justify-center gap-2">
      {onNewProject ? (
        <Button onClick={onNewProject}>
          <T>New project</T>
        </Button>
      ) : null}
      <Button variant="outline" onClick={onOpenFolder}>
        <T>Open a folder</T>
      </Button>
      {onStartWithoutProject ? (
        <Button variant="ghost-muted" onClick={onStartWithoutProject}>
          <T>Start without a project</T>
        </Button>
      ) : null}
    </div>
  );
}
