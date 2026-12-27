import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComputerControlStatus } from "@t3tools/contracts/computerControl";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ZapIcon } from "lucide-react";
import { use } from "react";

import { cn } from "../../lib/utils";
import { computerControlEnvironment } from "../../state/computerControl";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import {
  type SuperAgentControl,
  SuperAgentEnvironmentContext,
  useSuperAgentMode,
} from "../../state/superAgent";
import { saveComputerSetupInProgress } from "../settings/computerSetupProgress";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { useSearchableSetting } from "../settings/settingsSearch";
import { Button } from "../ui/button";
import { MenuCheckboxItem, MenuSeparator } from "../ui/menu";
import { Switch } from "../ui/switch";

/** What a person has to know about the switch now, or null when nothing is in the way. */
function useSuperAgentHint(mode: SuperAgentControl): string | null {
  const gt = useGT();
  if (mode.asking) return gt`Answer the question that Fox shows on this computer.`;
  if (mode.error !== null) return mode.error;
  if (mode.on || mode.change !== null) return null;
  if (mode.availability === "managed") return gt`Your organization does not allow Full access.`;
  return gt`You can turn it on only in the Fox desktop app, on the computer it is for.`;
}

export function SuperAgentSettings() {
  const { environment } = useSettingsScope();
  const environmentId =
    environment?.connection.phase === "connected" ? environment.environmentId : null;
  const mode = useSuperAgentMode(environmentId);
  return environmentId === null || mode === null ? null : (
    <SuperAgentSettingsSection
      mode={mode}
      missing={
        mode.on ? (
          <SuperAgentPermissions environmentId={environmentId} className="px-4 py-3" />
        ) : null
      }
    />
  );
}

export function SuperAgentSettingsSection({
  mode,
  missing,
}: {
  mode: SuperAgentControl;
  missing?: React.ReactNode;
}) {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const hint = useSuperAgentHint(mode);
  return (
    <SettingsSection title={gt`Super agent mode`}>
      <SettingsRow
        {...searchable("super-agent-mode")}
        description={gt`Gives every agent all permissions, in every thread and project, without asking you: your files, commands, all apps on this computer, passwords, system settings and connected computers. Fox tells you more before it turns on. When you turn it off, every thread goes back to its own permissions and agents that need more than those stop.`}
        status={hint === null ? null : <span role="status">{hint}</span>}
        control={
          <Switch
            checked={mode.on}
            disabled={mode.change === null}
            aria-label={gt`Super agent mode`}
            onCheckedChange={(on) => mode.change?.(on)}
          />
        }
      />
      {missing}
    </SettingsSection>
  );
}

/** The system's own permissions, which only the person can give. */
function SuperAgentPermissions({
  environmentId,
  className,
}: {
  environmentId: EnvironmentId;
  className: string;
}) {
  const navigate = useNavigate();
  const status = useEnvironmentQuery(
    computerControlEnvironment.status({ environmentId, input: {} }),
  );
  return (
    <SuperAgentPermissionsNotice
      status={status.data}
      className={className}
      onSetUp={() => {
        saveComputerSetupInProgress(environmentId, true);
        void navigate({ to: "/settings/computer-control" });
      }}
    />
  );
}

export function SuperAgentPermissionsNotice({
  status,
  className,
  onSetUp,
}: {
  status: ComputerControlStatus | null;
  className?: string;
  onSetUp: () => void;
}) {
  if (status?.availability !== "ready" || status.permissions.every(({ granted }) => granted)) {
    return null;
  }
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 text-xs", className)}>
      <span>
        <T>One step is left: this computer has to allow Fox to use its apps.</T>
      </span>
      <Button size="xs" variant="outline" onClick={onSetUp}>
        <T>Set up</T>
      </Button>
    </div>
  );
}

/** The switch in a chat's permissions menu. */
export function SuperAgentMenuItem() {
  const mode = useSuperAgentMode(use(SuperAgentEnvironmentContext));
  return mode === null ? null : <SuperAgentMenuSwitch mode={mode} />;
}

export function SuperAgentMenuSwitch({ mode }: { mode: SuperAgentControl }) {
  const hint = useSuperAgentHint(mode);
  return (
    <>
      <MenuSeparator />
      <MenuCheckboxItem
        variant="switch"
        className="w-72"
        checked={mode.on}
        disabled={mode.change === null}
        closeOnClick
        onCheckedChange={(on) => mode.change?.(on)}
      >
        <span className="grid gap-0.5">
          <span>
            <T>Super agent mode</T>
          </span>
          <span className="text-muted-foreground text-xs leading-4">
            {hint ??
              (mode.on ? (
                <T>On for all threads. The choice above applies again when you turn this off.</T>
              ) : (
                <T>All permissions for every agent, in all threads.</T>
              ))}
          </span>
        </span>
      </MenuCheckboxItem>
    </>
  );
}

/** Stays in the sidebar as long as the mode is on anywhere. */
export function SuperAgentBanners() {
  const configs = useServerConfigs();
  const on = [...configs].filter(([, config]) => config.superAgent?.on === true);
  return on.map(([environmentId, config]) => (
    <SuperAgentEnvironmentBanner
      key={environmentId}
      environmentId={environmentId}
      label={configs.size > 1 ? config.environment.label : null}
    />
  ));
}

function SuperAgentEnvironmentBanner({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string | null;
}) {
  const mode = useSuperAgentMode(environmentId);
  return mode === null ? null : (
    <SuperAgentBanner
      mode={mode}
      label={label}
      missing={<SuperAgentPermissions environmentId={environmentId} className="mt-2" />}
    />
  );
}

export function SuperAgentBanner({
  mode,
  label,
  missing,
}: {
  mode: SuperAgentControl;
  /** The computer's name, when there are several. */
  label: string | null;
  missing?: React.ReactNode;
}) {
  const gt = useGT();
  return (
    <section
      aria-label={gt`Super agent mode`}
      className="rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2 text-sm"
    >
      <div className="flex items-center gap-2">
        <ZapIcon aria-hidden className="size-4 shrink-0 text-warning" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">
            <T>Super agent mode is on</T>
          </span>
          {label === null ? null : (
            <span className="block truncate text-muted-foreground text-xs">{label}</span>
          )}
        </span>
        <Button
          size="xs"
          variant="outline"
          disabled={mode.change === null}
          onClick={() => mode.change?.(false)}
        >
          <T>Turn off</T>
        </Button>
      </div>
      {mode.error === null ? null : (
        <p role="alert" className="mt-1 text-xs">
          {mode.error}
        </p>
      )}
      {missing}
    </section>
  );
}
