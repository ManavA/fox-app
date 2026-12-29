import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  SkillImprovementAction,
  SkillImprovementMode,
  SkillImprovementView,
} from "@t3tools/contracts/savedSkills";
import { Link } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import {
  skillLearningLabels,
  skillLearningMode,
  skillLearningModes,
  skillLearningRows,
  skillLearningSwitches,
} from "@t3tools/client-runtime/state/saved-skills";

import { useEnvironmentQuery } from "../../state/query";
import { skillLearningEnvironment } from "../../state/savedSkills";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

export function SkillLearning({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const view = useEnvironmentQuery(skillLearningEnvironment.view({ environmentId, input: {} }));
  const setMode = useAtomCommand(skillLearningEnvironment.setMode);
  const act = useAtomCommand(skillLearningEnvironment.act);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope) && !readOnly;
  if (view.data === null) return null;

  return (
    <SkillLearningRows
      environmentId={environmentId}
      view={view.data}
      disabled={!canChange}
      onMode={async (mode) => {
        await setMode({ environmentId, input: { mode } });
        view.refresh();
      }}
      onAction={async (input) => {
        await act({ environmentId, input });
        view.refresh();
      }}
    />
  );
}

export function SkillLearningRows({
  environmentId,
  view,
  disabled = false,
  onMode,
  onAction,
}: {
  readonly environmentId: EnvironmentId;
  readonly view: SkillImprovementView;
  readonly disabled?: boolean;
  readonly onMode: (mode: SkillImprovementMode) => void;
  readonly onAction: (action: SkillImprovementAction) => void;
}) {
  const m = useMessages();
  const labels = skillLearningLabels(m, view);
  const entries = skillLearningRows(view, m);
  return (
    <>
      <SettingsRow
        title={labels.title}
        {...(labels.description === undefined ? {} : { description: labels.description })}
        control={
          <select
            aria-label={labels.title}
            className="rounded-md border bg-background px-2 py-1 text-sm"
            value={view.mode}
            disabled={disabled}
            onChange={(event) => {
              const mode = skillLearningMode(event.currentTarget.value);
              if (mode) onMode(mode);
            }}
          >
            {skillLearningModes.map((mode) => (
              <option key={mode} value={mode}>
                {labels.modes[mode]}
              </option>
            ))}
          </select>
        }
      />
      {view.mode !== "off" && (
        <SettingsRow
          title={labels.localModel}
          description={view.localModel === null ? labels.noLocalModel : view.localModel}
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => onAction({ id: "0", action: "test-model" })}
            >
              {labels.testModel}
            </Button>
          }
        />
      )}
      {skillLearningSwitches(view, m).map(
        ({ title, description, action, disabled: unavailable }) => (
          <SettingsRow
            key={title}
            title={title}
            description={description}
            control={
              <Button
                size="xs"
                variant="outline"
                aria-label={`${title}: ${labels.actions[action]}`}
                disabled={disabled || unavailable}
                onClick={() => onAction({ id: "0", action })}
              >
                {labels.actions[action]}
              </Button>
            }
          />
        ),
      )}
      {(view.mode !== "off" || entries.length > 0) && (
        <SettingsRow title={labels.learned}>
          {entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.empty}</p>
          ) : (
            <ul className="divide-y">
              {entries.map(({ id, change, proof, lines, acts, depth, threadId }) => (
                <li
                  id={`skill-learning-${id}`}
                  key={id}
                  style={{ paddingInlineStart: Math.min(depth, 8) * 12 }}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div>
                    <p className="text-sm">{change}</p>
                    {proof !== undefined && (
                      <p className="text-xs text-muted-foreground">
                        {proof}
                        {threadId !== undefined && (
                          <>
                            {" · "}
                            <Link
                              className="underline"
                              to="/$environmentId/$threadId"
                              params={{ environmentId, threadId }}
                            >
                              <T>Open its chat</T>
                            </Link>
                          </>
                        )}
                      </p>
                    )}
                    {lines.map((line) => (
                      <p key={line} className="text-xs whitespace-pre-wrap text-muted-foreground">
                        {line}
                      </p>
                    ))}
                  </div>
                  <div className="flex gap-1">
                    {acts.map(({ action, disabled: unavailable, label }) => (
                      <Button
                        key={action}
                        size="xs"
                        variant={action === "dismiss" || label !== undefined ? "ghost" : "outline"}
                        disabled={disabled || unavailable}
                        onClick={() => onAction({ id, action })}
                      >
                        {label ?? labels.actions[action]}
                      </Button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SettingsRow>
      )}
    </>
  );
}
