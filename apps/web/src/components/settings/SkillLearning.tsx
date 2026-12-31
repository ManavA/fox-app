import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  SkillImprovementAction,
  SkillImprovementMode,
  SkillImprovementView,
} from "@t3tools/contracts/savedSkills";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { skillLearningPage, type LearningGroup } from "@t3tools/client-runtime/state/saved-skills";

import { bareReason } from "../../lib/bareReason";
import { useEnvironmentQuery } from "../../state/query";
import { skillLearningEnvironment } from "../../state/savedSkills";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { AdvancedSettings } from "./AdvancedSettings";
import { SettingsLoadingNotice, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function SkillLearning({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const view = useEnvironmentQuery(skillLearningEnvironment.view({ environmentId, input: {} }));
  const setMode = useAtomCommand(skillLearningEnvironment.setMode);
  const act = useAtomCommand(skillLearningEnvironment.act);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  if (view.data === null) {
    return view.error === null ? (
      <SettingsLoadingNotice />
    ) : (
      <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
        <p role="alert">
          {gt`Fox could not load this page: ${{ reason: bareReason(view.error) }}.`}
        </p>
        <Button size="sm" variant="outline" onClick={view.refresh}>
          <T>Try again</T>
        </Button>
      </div>
    );
  }

  return (
    <SkillLearningSections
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

export function SkillLearningSections({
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
  const setting = useSearchableSetting();
  const { toggle, empty, groups, advanced, openChat } = skillLearningPage(view, m);
  const { localModel } = advanced;
  const rows = ({ rows }: LearningGroup) => (
    <ul className="divide-y divide-border/50">
      {rows.map(({ id, text, lines, acts, depth, threadId }) => (
        <li
          id={`skill-learning-${id}`}
          key={id}
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-3 sm:px-4"
        >
          <div
            className="min-w-0 flex-1 basis-64 space-y-0.5"
            style={{ paddingInlineStart: Math.min(depth, 8) * 12 }}
          >
            <p className="text-sm wrap-anywhere">{text}</p>
            {lines.map((line) => (
              <p
                key={line}
                className="text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground"
              >
                {line}
              </p>
            ))}
            {threadId !== undefined && (
              <Link
                className="text-xs text-muted-foreground underline hover:text-foreground"
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId }}
              >
                {openChat}
              </Link>
            )}
          </div>
          <div className="flex gap-1">
            {acts.map(({ action, label, disabled: unavailable }, index) => (
              <Button
                key={action}
                size="xs"
                variant={index === 0 ? "outline" : "ghost"}
                aria-label={`${label}: ${text}`}
                disabled={disabled || unavailable}
                onClick={() => onAction({ id, action })}
              >
                {label}
              </Button>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <SettingsSection title={toggle.title} hideTitle>
        <SettingsRow
          {...setting("learning")}
          control={
            <Switch
              aria-label={toggle.title}
              checked={toggle.on}
              disabled={disabled}
              onCheckedChange={() => onMode(toggle.input.mode)}
            />
          }
        />
      </SettingsSection>
      {empty !== undefined && <p className="px-3 text-sm text-muted-foreground sm:px-4">{empty}</p>}
      {groups.map((group) => (
        <SettingsSection key={group.id} title={group.title}>
          {rows(group)}
        </SettingsSection>
      ))}
      {advanced.shown && (
        <SettingsSection title={advanced.title} hideTitle>
          <AdvancedSettings targetIds={["learning-tests"]}>
            {advanced.pastTasks !== undefined && (
              <p className="px-3 py-3 text-sm sm:px-4">{advanced.pastTasks}</p>
            )}
            {advanced.toggles.map(
              ({ title, description, on, disabled: unavailable, input }, index) => (
                <SettingsRow
                  key={title}
                  {...(index === 0 ? { id: "learning-tests" } : {})}
                  title={title}
                  description={description}
                  control={
                    <Switch
                      aria-label={title}
                      checked={on}
                      disabled={disabled || unavailable}
                      onCheckedChange={() =>
                        "mode" in input
                          ? onMode(input.mode)
                          : onAction({ id: "0", action: input.action })
                      }
                    />
                  }
                />
              ),
            )}
            {localModel && (
              <SettingsRow
                title={localModel.title}
                description={localModel.value}
                control={
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`${localModel.test}: ${localModel.title}`}
                    disabled={disabled}
                    onClick={() => onAction({ id: "0", action: "test-model" })}
                  >
                    {localModel.test}
                  </Button>
                }
              />
            )}
            {advanced.groups.map((group) => (
              <div key={group.id} role="group" aria-label={group.title}>
                <h3 className="px-3 pt-3 text-sm font-medium sm:px-4">{group.title}</h3>
                {rows(group)}
              </div>
            ))}
          </AdvancedSettings>
        </SettingsSection>
      )}
    </>
  );
}
