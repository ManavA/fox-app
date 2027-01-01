import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FoxdbDiagnostics } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";

import { bareReason } from "../../lib/bareReason";
import { foxdbDiagnostics } from "../../state/projects";
import { formatEnvironmentQueryError } from "../../state/query";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function FoxdbDiagnosticRows({ diagnostics }: { diagnostics: FoxdbDiagnostics }) {
  const gt = useGT();
  const unavailable = gt`Unavailable`;
  const install = gt`Install fox and foxd on this host.`;
  const retry = gt`Check FoxDB on this host and refresh.`;
  const indexLabel = { indexed: gt`Indexed`, unindexed: gt`Not indexed`, unavailable };
  const mcpLabel = {
    automatic: gt`Automatic`,
    unconfigured: gt`Not configured`,
    configured: gt`Configured`,
    disabled: gt`Disabled`,
    duplicate: gt`Configured twice`,
    unavailable,
  };
  const mcpHint = {
    automatic: gt`Fox adds it to each session.`,
    unconfigured: gt`Configure FoxDB in MCP settings.`,
    configured: null,
    disabled: gt`Enable foxdb in MCP settings.`,
    duplicate: gt`FoxDB is set up in Fox and in this agent. Keep one copy: remove it in Settings → Tools or from the agent's own configuration.`,
    unavailable: install,
  };
  const versionHint = {
    ok: null,
    "too-old": gt`Update fox to a version that supports read-only diagnostics.`,
    missing: install,
    unreadable: gt`Run fox --version on this host to check the executable.`,
  };
  const daemonLabel = {
    running: gt`Running`,
    stopped: gt`Stopped`,
    missing: gt`Missing`,
    unavailable,
  };
  const daemonHint = {
    running: null,
    stopped: gt`Start foxd on this host.`,
    missing: install,
    unavailable: retry,
  };
  const { version, daemon, projectIndex, worktreeIndex, claudeMcp, codexMcp, foxDev, codexFoxDev } =
    diagnostics;
  const indexHints = {
    busy: gt`FoxDB is busy. Wait for indexing to finish and refresh.`,
    "migration-needed": gt`The FoxDB store needs a migration. Run ${{ command: "fox index ." }} on this host, then refresh.`,
  };
  const { projectIndexHint, worktreeIndexHint } = diagnostics;
  const rows = [
    [gt`Fox executable`, version.path ?? gt`Missing`, version.path === null ? install : null],
    [gt`Fox version`, version.version ?? unavailable, versionHint[version.state]],
    [gt`Fox daemon`, daemonLabel[daemon], daemonHint[daemon]],
    [
      gt`Project index`,
      indexLabel[projectIndex],
      projectIndex === "unindexed"
        ? gt`Run fox index . in the project root.`
        : projectIndex === "unavailable"
          ? projectIndexHint === undefined
            ? retry
            : indexHints[projectIndexHint]
          : null,
    ],
    [
      gt`Current folder copy index`,
      worktreeIndex === null ? gt`No folder copy selected` : indexLabel[worktreeIndex],
      worktreeIndex === null
        ? gt`Open Settings from a chat in a folder copy.`
        : worktreeIndex === "unindexed"
          ? gt`Use a FoxDB MCP tool from this folder copy to index it.`
          : worktreeIndex === "unavailable"
            ? worktreeIndexHint === undefined
              ? retry
              : indexHints[worktreeIndexHint]
            : null,
    ],
    [gt`Claude Code MCP`, mcpLabel[claudeMcp], mcpHint[claudeMcp]],
    [gt`Codex MCP`, mcpLabel[codexMcp], mcpHint[codexMcp]],
    [
      gt`Claude Code fox-dev plugin`,
      foxDev === "enabled" ? gt`Enabled` : foxDev === "installed" ? gt`Installed` : gt`Disabled`,
      foxDev === "disabled" ? gt`Enable fox-dev in Claude Code settings.` : null,
    ],
    [
      gt`Codex fox-dev plugin`,
      codexFoxDev === "installed"
        ? gt`Installed`
        : codexFoxDev === "disabled"
          ? gt`Disabled`
          : gt`Not installed`,
      codexFoxDev === "installed" ? null : gt`Manage fox-dev in Codex plugin settings.`,
    ],
  ];
  return (
    <dl className="grid gap-2 text-sm">
      {rows.map(([label, value, hint]) => (
        <div key={label} className="grid gap-1 sm:grid-cols-[minmax(10rem,1fr)_2fr]">
          <dt>{label}</dt>
          <dd className="min-w-0 break-all text-muted-foreground">
            <span>{value}</span>
            {hint ? <p className="break-normal">{hint}</p> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function FoxdbCheckoutDiagnostics({
  environmentId,
  projectId,
  threadId,
  workspaceRoot,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadId?: ThreadId | undefined;
  workspaceRoot: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const atom = foxdbDiagnostics({
    environmentId,
    input: { projectId, ...(threadId ? { threadId } : {}) },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const diagnostics = AsyncResult.getOrElse(result, () => null);
  return (
    <div className="space-y-3 px-3 py-3 sm:px-4">
      <div className="flex items-center justify-between gap-2">
        <SharedTooltipTrigger
          label={workspaceRoot}
          render={<h3 className="min-w-0 truncate text-sm font-medium" />}
        >
          {workspaceRoot}
        </SharedTooltipTrigger>
        <Button size="xs" variant="outline" disabled={result.waiting} onClick={refresh}>
          {gt`Refresh`}
        </Button>
      </div>
      {diagnostics ? (
        <FoxdbDiagnosticRows diagnostics={diagnostics} />
      ) : (
        <p className="text-sm text-muted-foreground">
          {result._tag === "Failure"
            ? gt`Could not load FoxDB diagnostics: ${{ reason: bareReason(formatEnvironmentQueryError(result.cause, m)) }}. Refresh to try again.`
            : gt`Checking FoxDB on this host…`}
        </p>
      )}
    </div>
  );
}
