import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FoxAgent } from "@t3tools/contracts/fox";
import type { FoxSkillOrder } from "@t3tools/contracts/settings";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { bareReason } from "../../lib/bareReason";
import { foxAgents } from "../../state/projects";
import { formatEnvironmentQueryError } from "../../state/query";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { FoxAgentProblem } from "../fox/FoxAgentProblem";
import { FoxdbUpdateNotice } from "../fox/FoxdbInstallation";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export interface FoxAgentLine extends FoxAgent {
  readonly name: string;
  readonly version?: ServerProvider["version"] | undefined;
  readonly executable?: ServerProvider["executable"];
}

/** What each agent gets from Fox, with the reason when it gets nothing. */
export function FoxAgentLines({
  agents,
  canChange,
  onChooseSkills,
}: {
  readonly agents: ReadonlyArray<FoxAgentLine>;
  readonly canChange: boolean;
  readonly onChooseSkills: (agent: FoxAgentLine, use: boolean | FoxSkillOrder) => void;
}) {
  const gt = useGT();
  const foxdb = {
    fox: gt`FoxDB on`,
    hints: gt`FoxDB context only`,
    settings: gt`FoxDB from Fox settings`,
    own: gt`Own FoxDB`,
    off: gt`FoxDB off`,
    missing: gt`FoxDB could not start`,
    broken: gt`FoxDB did not answer. The agent works without it.`,
    away: gt`FoxDB folder missing`,
    external: gt`Own OpenCode server`,
  };
  const skills = {
    fox: gt`Fox skills on`,
    own: gt`Own Fox skills`,
    off: gt`Fox skills off`,
    "other-pack": gt`Fox skills off`,
    unsupported: gt`Fox skills unavailable`,
    external: gt`Own OpenCode server`,
  };
  return (
    <ul className="divide-y">
      {agents.map((agent) => (
        <li
          key={agent.instanceId}
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-sm sm:px-4"
        >
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium">{agent.name}</p>
            {agent.executable ? (
              <p className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
                <span>
                  {agent.executable.source === "bundled"
                    ? gt`Comes with Fox`
                    : gt`From this computer`}
                </span>
                {agent.version ? <span className="tabular-nums">{agent.version}</span> : null}
              </p>
            ) : null}
            <p className="text-muted-foreground">{foxdb[agent.foxdb]}</p>
            {agent.skills === "external" || (agent.skillPack && agent.skills !== "own") ? null : (
              <p className="text-muted-foreground">{skills[agent.skills]}</p>
            )}
          </div>
          {agent.skillPack && ["fox", "off", "other-pack"].includes(agent.skills) ? (
            <Select<FoxSkillOrder>
              value={agent.skillOrder ?? (agent.skills === "other-pack" ? "only-pack" : null)}
              disabled={!canChange}
              onValueChange={(value) => {
                if (value !== null) onChooseSkills(agent, value);
              }}
              items={[
                { value: "fox-first", label: gt`Fox first` },
                { value: "only-pack", label: gt`Only ${{ pack: agent.skillPack }}` },
                { value: "both", label: gt`Both, no order` },
              ]}
            >
              <SelectTrigger size="sm" aria-label={gt`Fox skills for ${{ agent: agent.name }}`}>
                <SelectValue placeholder={skills.off} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fox-first">{gt`Fox first`}</SelectItem>
                <SelectItem value="only-pack">{gt`Only ${{ pack: agent.skillPack }}`}</SelectItem>
                <SelectItem value="both">{gt`Both, no order`}</SelectItem>
              </SelectContent>
            </Select>
          ) : agent.skills === "fox" || agent.skills === "off" ? (
            <Switch
              checked={agent.skills === "fox"}
              disabled={!canChange}
              onCheckedChange={(checked) => onChooseSkills(agent, checked ? "fox-first" : false)}
              aria-label={gt`Fox skills for ${{ agent: agent.name }}`}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const nameOf = (agent: FoxAgent, providers: ReadonlyArray<ServerProvider>): FoxAgentLine => {
  const provider = providers.find(({ instanceId }) => instanceId === agent.instanceId);
  return {
    ...agent,
    name: provider?.displayName ?? agent.instanceId,
    version: provider?.installedVersion ?? provider?.version,
    executable: provider?.executable,
  };
};

export function FoxAgentStatus({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const atom = foxAgents({ environmentId, input: {} });
  const result = useAtomValue(atom);
  const check = useAtomRefresh(atom);
  const agents = AsyncResult.getOrElse(result, () => null);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canChange =
    useEnvironmentScope(environmentId, AuthSettingsWriteScope) && settings.claudeFoxDevEnabled;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 pt-3 text-sm text-muted-foreground sm:px-4">
        <Button size="sm" variant="outline" disabled={result.waiting} onClick={check}>
          {result.waiting ? gt`Checking…` : gt`Check`}
        </Button>
      </div>
      <div className="px-3 pt-3 empty:hidden sm:px-4">
        <FoxAgentProblem environmentId={environmentId} />
      </div>
      {agents === null ? (
        result._tag === "Failure" ? (
          <p role="alert" className="px-3 py-3 text-sm text-destructive-foreground sm:px-4">
            {gt`Could not check agents: ${{ reason: bareReason(formatEnvironmentQueryError(result.cause, m)) }}.`}
          </p>
        ) : null
      ) : (
        <FoxAgentLines
          agents={agents.map((agent) => nameOf(agent, providers))}
          canChange={canChange}
          onChooseSkills={({ instanceId }, use) => {
            updateSettings(
              { foxSkillsByAgent: { ...settings.foxSkillsByAgent, [instanceId]: use } },
              { onSaved: check },
            );
          }}
        />
      )}
    </div>
  );
}

/** Fox's tools and skills for every agent: the two switches, then what comes of them. */
export function FoxAgentSettings({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId);
  const check = useAtomRefresh(foxAgents({ environmentId, input: {} }));
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope) && !readOnly;
  return (
    <>
      <SettingsRow
        {...searchableSetting("fox-db-agents")}
        description={gt`FoxDB helps agents find project code and use saved notes. Ask in chat as usual.`}
        control={
          <Switch
            checked={settings.foxdbForAgents}
            disabled={!canWrite}
            onCheckedChange={(checked) =>
              updateSettings({ foxdbForAgents: checked }, { onSaved: check })
            }
            aria-label={gt`FoxDB for agents`}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("fox-skills")}
        control={
          <Switch
            checked={settings.claudeFoxDevEnabled}
            disabled={!canWrite}
            onCheckedChange={(checked) =>
              updateSettings({ claudeFoxDevEnabled: checked }, { onSaved: check })
            }
            aria-label={gt`Fox skills for every agent`}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("native-terminal-fox-tools")}
        control={
          <Switch
            checked={settings.nativeTerminalFoxTools}
            disabled={!canWrite}
            onCheckedChange={(checked) => updateSettings({ nativeTerminalFoxTools: checked })}
            aria-label={gt`Fox tools in native tabs`}
          />
        }
      />
      <FoxAgentStatus environmentId={environmentId} />
    </>
  );
}

/** The part of a project's settings that says how its agents reach foxdb. */
export function FoxdbAgents({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return (
    <>
      <div className="flex flex-col items-start gap-2 px-3 pt-3 text-sm text-muted-foreground empty:hidden sm:px-4">
        <FoxdbUpdateNotice environmentId={environmentId} offerTerminal />
      </div>
      <FoxAgentStatus environmentId={environmentId} />
    </>
  );
}
