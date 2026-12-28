import { scopeProjectRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { FolderIcon } from "lucide-react";
import { readThreadShells } from "../state/entities";
import { buildThreadRouteParams } from "../threadRoutes";
import { workspaceLayoutStore } from "../workspaceLayoutStore";

export function SpaceList({
  projects,
  environmentLabels,
  onOpenEmpty,
}: {
  readonly projects: readonly EnvironmentProject[];
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
  readonly onOpenEmpty: (project: ScopedProjectRef) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const spaces = projects.filter((project) => project.archivedAt == null);
  if (spaces.length === 0) return null;
  const showSpace = (project: ScopedProjectRef) => {
    const key = scopedProjectKey(project);
    const space = workspaceLayoutStore
      .getState()
      .layout.spaces.find((candidate) => scopedProjectKey(candidate.project) === key);
    const tab = space?.tabs.find((candidate) => candidate.id === space.activeTab);
    const thread =
      tab?.thread ??
      readThreadShells().find(
        (candidate) =>
          candidate.environmentId === project.environmentId &&
          candidate.projectId === project.projectId &&
          candidate.deletedAt == null,
      );
    if (thread) {
      const ref =
        "threadId" in thread
          ? thread
          : { environmentId: thread.environmentId, threadId: thread.id };
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
      return;
    }
    onOpenEmpty(project);
  };
  const titleCounts = new Map<string, number>();
  for (const { title } of spaces) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  return (
    <section className="px-2 py-2">
      <h2 className="px-2 pb-1 font-mono text-xs text-muted-foreground">{gt`Spaces`}</h2>
      <ul aria-label={gt`Spaces`} className="flex flex-col">
        {spaces.map((project) => {
          const ref = scopeProjectRef(project.environmentId, project.id);
          const machine =
            (titleCounts.get(project.title) ?? 0) > 1
              ? environmentLabels.get(project.environmentId)
              : undefined;
          return (
            <li key={scopedProjectKey(ref)}>
              <button
                type="button"
                onClick={() => showSpace(ref)}
                className="flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-start text-xs hover:bg-muted focus-visible:outline-ring"
              >
                <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{project.title}</span>
                {machine ? (
                  <span className="truncate font-mono text-muted-foreground">{machine}</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
