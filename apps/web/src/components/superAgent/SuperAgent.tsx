import { useAtomValue } from "@effect/atom-react";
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
  useRepeatSuperAgentOff,
  useSuperAgentMode,
} from "../../state/superAgent";
import { superAgentOffAtom } from "../../state/superAgentOff";
import { SettingsGroup } from "../settings/SettingsGroup";
import { SettingsRow } from "../settings/settingsLayout";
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
  if (mode.on || mode.change !== null || mode.connected === false) return null;
  if (mode.availability === "managed") return gt`Your organization does not allow Full access.`;
  return gt`You can turn it on only in the Fox desktop app, on the computer it is for.`;
}

export function SuperAgentSettings() {
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const mode = useSuperAgentMode(environmentId);
  return environmentId === null || mode === null || !mode.inSettings ? null : (
    <SuperAgentSettingsSection
      mode={mode}
      missing={
        mode.on && mode.connected ? (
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
    <SettingsGroup>
      <SettingsRow
        {...searchable("super-agent-mode")}
        description={gt`Gives every agent all permissions without asking.`}
        status={
          hint !== null ? (
            <span role="status">{hint}</span>
          ) : mode.on && mode.untilQuit ? (
            <T>It turns off when Fox closes. This computer cannot keep it on safely.</T>
          ) : null
        }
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
    </SettingsGroup>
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
      onSetUp={() => void navigate({ to: "/setup/computer", search: { machine: environmentId } })}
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
                <T>On for all chats. The choice above applies again when you turn this off.</T>
              ) : (
                <T>All permissions for every agent, in all chats.</T>
              ))}
          </span>
        </span>
      </MenuCheckboxItem>
    </>
  );
}

export function SuperAgentBanners() {
  const configs = useServerConfigs();
  const offs = useAtomValue(superAgentOffAtom);
  const on = [...configs].filter(
    ([id, config]) => config.superAgent?.on === true && offs.get(id) !== "here",
  );
  const repeats = [...offs.keys()].map((id) => <RepeatSuperAgentOff key={id} environmentId={id} />);
  if (on.length === 0) return repeats;
  return (
    <div className="flex flex-wrap justify-end gap-1 border-t border-border bg-sidebar px-2 py-1">
      {repeats}
      {on.map(([environmentId, config]) => (
        <SuperAgentEnvironmentBanner
          key={environmentId}
          environmentId={environmentId}
          label={configs.size > 1 ? config.environment.label : null}
        />
      ))}
    </div>
  );
}

function RepeatSuperAgentOff({ environmentId }: { environmentId: EnvironmentId }) {
  useRepeatSuperAgentOff(environmentId);
  return null;
}

function SuperAgentEnvironmentBanner({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string | null;
}) {
  const mode = useSuperAgentMode(environmentId);
  return mode?.on ? <SuperAgentBanner mode={mode} label={label} /> : null;
}

export function SuperAgentBanner({
  mode,
  label,
}: {
  mode: SuperAgentControl;
  label: string | null;
}) {
  const gt = useGT();
  return (
    <section aria-label={gt`Super agent mode`}>
      <div className="flex min-h-8 items-center gap-2 rounded-md border border-warning-foreground bg-warning-surface px-2 text-xs text-warning-foreground">
        <ZapIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium">
          <T>Super agent mode</T>
          {label ? (
            <>
              {" "}
              · <bdi>{label}</bdi>
            </>
          ) : null}
        </span>
        <Button
          size="sm-touch"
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
    </section>
  );
}
