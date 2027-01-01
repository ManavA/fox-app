import type { AccessEnvironment, AccessPlace } from "@t3tools/client-runtime/access-matrix";
import {
  environmentMcpUrl,
  localEnvironmentMcpUrl,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { clientSessionName } from "@t3tools/client-runtime/environment-access";
import { t3ConnectMcpUrl } from "@t3tools/client-runtime/t3-connect-state";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { useCloudLinkState } from "../../cloud/cloudLinkState";
import { useBroadcastModeEnabled } from "../../hooks/useBroadcastMode";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { type ControlFoxClient, controlFoxSetup } from "./controlFoxSetup";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function ControlFoxSettings({
  environment,
  entry,
  onRemove,
}: {
  readonly environment: AccessEnvironment;
  readonly entry: ConnectionCatalogEntry;
  readonly onRemove: (place: AccessPlace) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const selectId = useId();
  const [client, setClient] = useState<ControlFoxClient>("claude");
  const broadcasting = useBroadcastModeEnabled();
  const cloud = useCloudLinkState(environment.environmentId);
  const connectedUrl = useEnvironmentHttpBaseUrl(environment.environmentId);
  const route = connectedUrl ?? environmentMcpUrl({ entry });
  const mcpUrl =
    t3ConnectMcpUrl({
      thisMachine: true,
      tunnelHostname: cloud.data?.tunnelHostname,
      relayEndpoint: undefined,
    }) ?? localEnvironmentMcpUrl({ entry });
  const dashboard = route === null ? null : new URL("/api/control/dashboard", route);
  if (broadcasting) dashboard?.searchParams.set("private", "1");
  const openDesktopDashboard =
    entry.target._tag === "PrimaryConnectionTarget" &&
    dashboard !== null &&
    ["127.0.0.1", "localhost", "[::1]"].includes(dashboard.hostname)
      ? window.desktopBridge?.openControlDashboard
      : undefined;
  const reportDashboardError = () =>
    toastManager.add({ type: "error", title: gt`Could not open dashboard` });

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy command` }),
  });
  const linkedAgents = environment.lists?.clientSessions.filter(
    (session) => session.subject === "mcp-client" && session.pairedComputer !== true,
  );

  return (
    <SettingsSection
      id="control-fox"
      title={gt`Let another agent control Fox`}
      headerAction={
        dashboard !== null && environment.scopes?.includes(AuthOrchestrationReadScope) ? (
          <Button
            size="xs"
            variant="outline"
            render={openDesktopDashboard === undefined ? <a href={dashboard.href} /> : undefined}
            onClick={
              openDesktopDashboard === undefined
                ? undefined
                : () => {
                    void openDesktopDashboard({
                      environmentId: environment.environmentId,
                      hidePrivateDetails: broadcasting,
                    }).then((opened) => {
                      if (!opened) reportDashboardError();
                    }, reportDashboardError);
                  }
            }
          >
            <T>Open dashboard</T>
          </Button>
        ) : undefined
      }
    >
      {mcpUrl !== null && !broadcasting ? (
        <SettingsRow
          title={
            <label htmlFor={selectId}>
              <T>Agent</T>
            </label>
          }
          status={
            client === "other"
              ? gt`Run in a project that uses .mcp.json. Sign in from your agent.`
              : gt`Run the command where your agent runs. Sign in when asked.`
          }
          control={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <select
                id={selectId}
                className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
                value={client}
                onChange={(event) => setClient(event.target.value as ControlFoxClient)}
              >
                <option value="claude">Claude Code</option>
                <option value="codex">Codex</option>
                <option value="other">{gt`Other`}</option>
              </select>
              <Button
                size="xs"
                variant="outline"
                onClick={() => copyToClipboard(controlFoxSetup(client, mcpUrl), undefined)}
              >
                {isCopied ? gt`Copied` : gt`Copy command`}
              </Button>
            </div>
          }
        />
      ) : null}
      {linkedAgents?.length === 0 ? <SettingsRow title={gt`No linked agents`} /> : null}
      {!broadcasting
        ? linkedAgents?.map((session) => {
            const label = clientSessionName(session);
            const name = label === session.subject ? gt`Outside agent` : label;
            return (
              <SettingsRow
                key={session.sessionId}
                title={<bdi dir={textDirection(name)}>{name}</bdi>}
                status={AUTH_SCOPE_OPTIONS.filter(({ scope }) => session.scopes.includes(scope))
                  .map(({ title }) => messages(title))
                  .join(" · ")}
                control={
                  environment.canWrite ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onRemove({ environment, sessions: [session], approved: null })}
                    >
                      <T>Remove</T>
                    </Button>
                  ) : undefined
                }
              />
            );
          })
        : null}
    </SettingsSection>
  );
}
