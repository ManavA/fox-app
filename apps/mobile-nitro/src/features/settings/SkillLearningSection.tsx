import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  createSkillLearningEnvironmentAtoms,
  skillLearningPage,
  type LearningGroup,
} from "@t3tools/client-runtime/state/saved-skills";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SkillImprovementAction, SkillImprovementMode } from "@t3tools/contracts/savedSkills";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { View } from "nitro-ui-renderer";
import { useState } from "react";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { MatrixListRow } from "./EnvironmentMatrix.tsx";

const learning = createSkillLearningEnvironmentAtoms(connectionAtomRuntime);

export function SkillLearningSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const query = learning.view({ environmentId, input: {} });
  const view = AsyncResult.getOrElse(useAtomValue(query), () => null);
  const refresh = useAtomRefresh(query);
  const disabled = !useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [open, setOpen] = useState(false);
  if (!view) return null;

  const { toggle, empty, groups, advanced, openChat, switchLabels } = skillLearningPage(view, m);
  const { localModel } = advanced;
  const onMode = async (mode: SkillImprovementMode) => {
    await runAtomCommand(appAtomRegistry, learning.setMode, { environmentId, input: { mode } });
    refresh();
  };
  const onAction = async (input: SkillImprovementAction) => {
    await runAtomCommand(appAtomRegistry, learning.act, { environmentId, input });
    refresh();
  };
  const section = ({ id, title, note, rows }: LearningGroup) => (
    <GroupedSection
      key={id}
      title={title}
      separated
      {...(note === undefined ? {} : { footer: note })}
    >
      {rows.map(({ threadId, ...row }) => (
        <View key={row.id} layout={{ paddingLeft: Math.min(row.depth, 8) * 12 }}>
          <MatrixListRow title={row.text} note={{ tone: "muted", text: row.lines.join("\n") }} />
          {(row.acts.length > 0 || threadId !== undefined) && (
            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 4,
                paddingLeft: 12,
                paddingBottom: 6,
              }}
            >
              {row.acts.map(({ action, label, disabled: unavailable }) => (
                <Button
                  key={action}
                  label={label}
                  compact
                  tone="text"
                  disabled={disabled || unavailable}
                  onPress={() => void onAction({ id: row.id, action })}
                />
              ))}
              {threadId !== undefined && (
                <Button
                  label={openChat}
                  compact
                  tone="text"
                  onPress={() => openAppLink({ kind: "thread", environmentId, threadId })}
                />
              )}
            </View>
          )}
        </View>
      ))}
    </GroupedSection>
  );
  return (
    <>
      <GroupedSection {...(empty === undefined ? {} : { footer: empty })}>
        <MatrixListRow
          title={toggle.title}
          action={toggle.on ? switchLabels.off : switchLabels.on}
          disabled={disabled}
          onPress={() => void onMode(toggle.input.mode)}
        />
      </GroupedSection>
      {groups.map(section)}
      {advanced.shown && (
        <Button
          label={advanced.title}
          accessibilityExpanded={open}
          compact
          tone="text"
          onPress={() => setOpen(!open)}
        />
      )}
      {advanced.shown && open && (
        <>
          {localModel && (
            <GroupedSection
              separated
              {...(advanced.pastTasks === undefined ? {} : { footer: advanced.pastTasks })}
            >
              {advanced.toggles.map(({ title, description, on, disabled: unavailable, input }) => (
                <MatrixListRow
                  key={title}
                  title={title}
                  note={{ tone: "muted", text: description }}
                  action={on ? switchLabels.off : switchLabels.on}
                  disabled={disabled || unavailable}
                  onPress={() =>
                    void ("mode" in input
                      ? onMode(input.mode)
                      : onAction({ id: "0", action: input.action }))
                  }
                />
              ))}
              <MatrixListRow
                title={localModel.title}
                {...(localModel.value === undefined ? {} : { value: localModel.value })}
                action={localModel.test}
                disabled={disabled}
                onPress={() => void onAction({ id: "0", action: "test-model" })}
              />
            </GroupedSection>
          )}
          {advanced.groups.map(section)}
        </>
      )}
    </>
  );
}
