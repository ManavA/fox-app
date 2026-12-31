import {
  TrimmedNonEmptyString,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { Link, Navigate, createFileRoute, redirect } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useAtomValue } from "@effect/atom-react";
import { T } from "gt-react";
import { StandalonePage } from "../components/ui/standalone-page";
import { TerminalViewport } from "../components/ThreadTerminalDrawer";
import { Button } from "../components/ui/button";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useEnvironment } from "../state/environments";
import { useEnvironmentScopeDenied } from "../state/session";
import { useKnownTerminalSessions } from "../state/terminalSessions";

const isTerminalId = Schema.is(TrimmedNonEmptyString);

export const Route = createFileRoute("/threads/$environmentId/$threadId")({
  validateSearch: (search): { terminal?: string | undefined } =>
    isTerminalId(search.terminal) ? { terminal: search.terminal } : {},
  beforeLoad: ({ context }) => {
    if (context.authGateState.status === "requires-auth") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: function ThreadLinkRedirect() {
    const params = Route.useParams();
    const { terminal } = Route.useSearch();
    return terminal === undefined ? (
      <Navigate to="/$environmentId/$threadId" params={params} search replace />
    ) : (
      <OpenKnownTerminal
        environmentId={params.environmentId as EnvironmentId}
        threadId={params.threadId as ThreadId}
        terminalId={terminal}
      />
    );
  },
});

function OpenKnownTerminal({
  environmentId,
  threadId,
  terminalId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly terminalId: string;
}) {
  const denied = useEnvironmentScopeDenied(environmentId, AuthTerminalReadScope);
  const connection = useEnvironment(environmentId)?.connection.phase;
  const sessions = useKnownTerminalSessions({ environmentId, threadId });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const summary = sessions?.find(({ target }) => target.terminalId === terminalId)?.state.summary;
  if (summary) {
    return (
      <main className="flex h-dvh min-w-0 flex-col bg-background">
        <header className="flex items-center justify-between gap-3 border-b px-4 py-2">
          <h1 className="min-w-0 truncate text-sm font-medium" dir="auto">
            {summary.label || <T>Terminal</T>}
          </h1>
          <Button
            variant="outline"
            size="sm"
            render={<Link to="/$environmentId/$threadId" params={{ environmentId, threadId }} />}
          >
            <T>Open chat</T>
          </Button>
        </header>
        <section className="min-h-0 flex-1">
          <TerminalViewport
            advancedTypography={false}
            threadRef={{ environmentId, threadId }}
            threadId={threadId}
            terminalId={terminalId}
            terminalLabel={summary.label}
            cwd={summary.cwd}
            worktreePath={summary.worktreePath}
            onSessionExited={() => {}}
            existingOnly
            visible
            keybindings={keybindings}
          />
        </section>
      </main>
    );
  }
  return (
    <StandalonePage>
      <p role="status">
        {sessions !== null || denied ? (
          <T>This terminal is unavailable on this device.</T>
        ) : connection === "offline" || connection === "error" ? (
          <T>The computer of this terminal is not reachable now.</T>
        ) : connection !== "connected" ? (
          <T>Connecting to the computer of this terminal…</T>
        ) : (
          <T>Looking for this terminal…</T>
        )}
      </p>
      <Button
        className="mt-4"
        variant="outline"
        render={<Link to="/$environmentId/$threadId" params={{ environmentId, threadId }} />}
      >
        <T>Open chat</T>
      </Button>
    </StandalonePage>
  );
}
