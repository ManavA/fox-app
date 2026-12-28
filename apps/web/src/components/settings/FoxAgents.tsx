import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FoxAgent } from "@t3tools/contracts/fox";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { foxAgents } from "../../state/projects";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import {
  FoxdbMissingFolder,
  FoxdbUpdateNotice,
  useMissingFoxdbFolder,
} from "../fox/FoxdbInstallation";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export interface FoxAgentLine extends FoxAgent {
  readonly name: string;
}

/** What each agent gets from Fox, with the reason when it gets nothing. */
export function FoxAgentLines({
  agents,
  canChange,
  onChooseSkills,
}: {
  readonly agents: ReadonlyArray<FoxAgentLine>;
  readonly canChange: boolean;
  readonly onChooseSkills: (agent: FoxAgentLine, use: boolean) => void;
}) {
  const gt = useGT();
  const foxdb = {
    fox: gt`fox-db: on`,
    hints: gt`fox-db: adds matching code to your messages. Fox cannot give this agent the tools.`,
    settings: gt`fox-db: on, from your MCP servers in Fox`,
    own: gt`fox-db: on, from the agent's own settings`,
    off: gt`fox-db: off, because it is turned off in Settings`,
    missing: gt`fox-db: off, because this computer has no fox-db`,
    broken: gt`fox-db: off, because it does not answer. Restart Fox, then check again.`,
    away: gt`fox-db: off, because its folder is missing, for example on a drive that is not connected`,
    external: gt`fox-db: off, because this agent runs on your own OpenCode server`,
  };
  const skillText = ({ skills, skillPack = "" }: FoxAgentLine) => {
    switch (skills) {
      // Only an older Fox on another computer still says this.
      case "unsupported":
        return gt`Fox skills: off, because Fox cannot give this agent skills`;
      case "fox":
        return gt`Fox skills: on`;
      case "external":
        return gt`Fox skills: off, because this agent runs on your own OpenCode server`;
      case "own":
        return gt`Fox skills: on, from the agent's own settings`;
      case "off":
        return gt`Fox skills: off, because they are turned off in Settings`;
      case "other-pack":
        return gt`Fox skills: off, because this agent uses ${{ pack: skillPack }}. Two skill packs give it two sets of rules.`;
    }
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
            <p className="text-muted-foreground">{foxdb[agent.foxdb]}</p>
            <p className="text-muted-foreground">{skillText(agent)}</p>
          </div>
          {!canChange ? null : agent.skills === "other-pack" ? (
            <Button size="sm" variant="outline" onClick={() => onChooseSkills(agent, true)}>
              {gt`Use Fox skills too`}
            </Button>
          ) : agent.skills === "fox" && agent.skillPack !== undefined ? (
            <Button size="sm" variant="outline" onClick={() => onChooseSkills(agent, false)}>
              {gt`Use only ${{ pack: agent.skillPack }}`}
            </Button>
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
  };
};

export function FoxAgentStatus({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const atom = foxAgents({ environmentId, input: {} });
  const result = useAtomValue(atom);
  const check = useAtomRefresh(atom);
  const agents = AsyncResult.getOrElse(result, () => null);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3 text-sm text-muted-foreground sm:px-4">
        <p>{gt`What each agent gets in its next session.`}</p>
        <Button size="sm" variant="outline" disabled={result.waiting} onClick={check}>
          {result.waiting ? gt`Checking…` : gt`Check`}
        </Button>
      </div>
      {agents === null ? (
        result._tag === "Failure" ? (
          <p role="alert" className="px-3 py-3 text-sm text-destructive-foreground sm:px-4">
            {gt`Could not check the agents. Try again.`}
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
        description={gt`Agents find code, callers and earlier decisions in an index that stays on this computer.`}
        control={
          <Switch
            checked={settings.foxdbForAgents}
            disabled={!canWrite}
            onCheckedChange={(checked) =>
              updateSettings({ foxdbForAgents: checked }, { onSaved: check })
            }
            aria-label={gt`fox-db for every agent`}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("fox-skills")}
        description={gt`Ways of working for planning, building, fixing and reviewing software. Agents load one when it fits, or when you type its name.`}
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
        description={gt`Loads fox-db and Fox skills when a native tab starts.`}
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
  const { missing, refresh } = useMissingFoxdbFolder(environmentId);
  return (
    <>
      <div className="flex flex-col items-start gap-2 px-3 pt-3 text-sm text-muted-foreground empty:hidden sm:px-4">
        {missing === null ? null : <FoxdbMissingFolder missing={missing} onCheck={refresh} />}
        <FoxdbUpdateNotice environmentId={environmentId} offerTerminal />
      </div>
      <FoxAgentStatus environmentId={environmentId} />
    </>
  );
}
