import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { QUICK_TERMINAL_MENU_ACTION } from "@t3tools/contracts/ipc";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect } from "react";
import { createPortal } from "react-dom";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../appearanceFonts";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { lazyPanel } from "../lib/lazyPanel";
import { OwnerWindowContext } from "../lib/ownerWindow";
import {
  closeQuickTerminalWindow,
  hideQuickTerminal,
  QUICK_TERMINAL_THREAD_ID,
  quickTerminalId,
  toggleQuickTerminal,
  useQuickTerminalStore,
} from "../quickTerminalStore";
import { registerMenuAction } from "../shortcuts/dispatcher";
import { useProject } from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";
import { terminalEnvironment } from "../state/terminal";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { PortalContainerContext } from "./ui/portal-container";
import { SharedTooltipProvider } from "./ui/shared-tooltip";

const TerminalViewport = lazyPanel(async () => {
  const { TerminalViewport } = await import("./ThreadTerminalDrawer");
  return { default: TerminalViewport };
});

function ProjectTerminal({
  project,
  shown,
}: {
  readonly project: EnvironmentProject;
  readonly shown: boolean;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const terminalId = quickTerminalId({
    environmentId: project.environmentId,
    projectId: project.id,
  });
  return (
    <TerminalViewport
      threadRef={scopeThreadRef(project.environmentId, QUICK_TERMINAL_THREAD_ID)}
      threadId={QUICK_TERMINAL_THREAD_ID}
      terminalId={terminalId}
      terminalLabel={gt`Quick terminal`}
      cwd={project.workspaceRoot}
      advancedTypography={advancedTypography}
      onSessionExited={() => {
        void hideQuickTerminal();
        useQuickTerminalStore.setState({ projectRef: null });
        void closeTerminal({
          environmentId: project.environmentId,
          input: { threadId: QUICK_TERMINAL_THREAD_ID, terminalId, deleteHistory: true },
        });
      }}
      visible={shown}
      keybindings={keybindings}
    />
  );
}

/** Draws the quick terminal into its own window, which the desktop app drops over other apps. */
export function QuickTerminalHost() {
  const gt = useGT();
  const router = useRouter();
  const { drop, projectRef, shown } = useQuickTerminalStore();
  const project = useProject(projectRef);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- answers the desktop app's system-wide shortcut, and closes the native window when a route without the app shell unmounts this host
  useEffect(() => {
    const stop = registerMenuAction(
      QUICK_TERMINAL_MENU_ACTION,
      () => void toggleQuickTerminal(router),
    );
    return () => {
      stop();
      closeQuickTerminalWindow();
    };
  }, [router]);
  if (drop === null) return null;
  return createPortal(
    <OwnerWindowContext value={drop.window}>
      <PortalContainerContext value={drop.popups}>
        <SharedTooltipProvider>
          <div
            data-thread-terminal-drawer
            className="flex h-dvh min-h-0 flex-col border-b border-border bg-background text-foreground"
          >
            <title>{gt`Quick terminal`}</title>
            <header className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/60 pr-1 pl-3 text-xs">
              <span className="truncate font-medium">{project?.title ?? gt`Quick terminal`}</span>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Hide quick terminal`}
                onClick={() => void hideQuickTerminal()}
              >
                <XIcon />
              </Button>
            </header>
            <div className="min-h-0 flex-1">
              {project ? (
                <ProjectTerminal
                  key={`${project.environmentId}:${project.id}`}
                  project={project}
                  shown={shown}
                />
              ) : (
                <p className="p-3 text-sm text-muted-foreground">
                  <T>Add a project in Fox to use the quick terminal.</T>
                </p>
              )}
            </div>
          </div>
        </SharedTooltipProvider>
      </PortalContainerContext>
    </OwnerWindowContext>,
    drop.terminal,
  );
}
