import { workspaceAreaProps } from "../lib/workspaceFocus";
import { T, useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { openImport } from "../importDialogStore";
import { useScratchProject } from "../hooks/useScratchProject";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { usePreparingSample } from "./tour/tourStore";
import { Spinner } from "./ui/spinner";
import { NoProjectButtons } from "./chat/NoProjectButtons";
import { NewProjectForm } from "./newProject/NewProjectForm";
import { canMakeProjects } from "./newProject/newProjectPlace";
import { askForNewProject, useIsNamingProject } from "./newProject/newProjectStore";
import { Button } from "./ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt`Home`);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const isNaming = useIsNamingProject(null);
  const isPreparingSample = usePreparingSample();
  const canMakeProject = useEnvironments().environments.some(canMakeProjects);
  const openProjectDraft = useNewThreadHandler();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty size="hero" className="flex-1">
          {isPreparingSample ? (
            <p role="status" className="flex items-center gap-3 text-sm text-muted-foreground">
              <Spinner />
              {gt`Preparing the sample…`}
            </p>
          ) : (
            <div className="w-full max-w-lg px-8 py-12">
              <EmptyHeader className="max-w-none">
                <EmptyTitle>{isNaming ? <T>New project</T> : <T>Start a project</T>}</EmptyTitle>
                {isNaming ? (
                  <div className="mt-6">
                    <NewProjectForm
                      draftRequest
                      preferredEnvironmentId={primaryEnvironmentId}
                      onCreated={async (ref) => {
                        await openProjectDraft(ref);
                      }}
                      onBack={() => undefined}
                    />
                  </div>
                ) : (
                  <>
                    <NoProjectButtons
                      onNewProject={canMakeProject ? () => askForNewProject(null) : null}
                      onOpenFolder={() =>
                        openCommandPalette({
                          open: "add-project",
                          ...(primaryEnvironmentId === null
                            ? {}
                            : { browseEnvironmentId: primaryEnvironmentId }),
                        })
                      }
                      onStartWithoutProject={
                        scratchTargetEnvironmentId === null
                          ? null
                          : () => void startScratchThread(scratchTargetEnvironmentId)
                      }
                    />
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      className="mt-2"
                      onClick={() => openImport()}
                    >
                      <DownloadIcon className="size-4" />
                      <T context="button, opens the import dialog">Import</T>
                    </Button>
                  </>
                )}
              </EmptyHeader>
            </div>
          )}
        </Empty>
      </div>
    </SidebarInset>
  );
}
