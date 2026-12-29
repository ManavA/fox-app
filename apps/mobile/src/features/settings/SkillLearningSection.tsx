import {
  createSkillLearningEnvironmentAtoms,
  skillLearningPage,
  type LearningGroup,
} from "@t3tools/client-runtime/state/saved-skills";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SkillImprovementAction, SkillImprovementMode } from "@t3tools/contracts/savedSkills";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { MatrixListRow } from "./components/EnvironmentMatrix";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const learning = createSkillLearningEnvironmentAtoms(connectionAtomRuntime);

export function SkillLearningSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const navigation = useNavigation();
  const query = useEnvironmentQuery(learning.view({ environmentId, input: {} }));
  const setMode = useAtomCommand(learning.setMode);
  const act = useAtomCommand(learning.act);
  const disabled = !useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [open, setOpen] = useState(false);
  const view = query.data;
  if (!view) return null;

  const { toggle, empty, groups, advanced, openChat } = skillLearningPage(view, m);
  const { localModel } = advanced;
  const onMode = async (mode: SkillImprovementMode) => {
    await setMode({ environmentId, input: { mode } });
    query.refresh();
  };
  const onAction = async (input: SkillImprovementAction) => {
    await act({ environmentId, input });
    query.refresh();
  };
  const section = ({ id, title, note, rows }: LearningGroup) => (
    <SettingsSection
      key={id}
      title={title}
      separated
      {...(note === undefined ? {} : { footer: note })}
    >
      {rows.map(({ threadId, ...row }) => (
        <View key={row.id} style={{ paddingStart: Math.min(row.depth, 8) * 12 }}>
          <MatrixListRow title={row.text} note={{ tone: "muted", text: row.lines.join("\n") }} />
          {(row.acts.length > 0 || threadId !== undefined) && (
            <View className="flex-row flex-wrap gap-1 px-4 pb-2">
              {row.acts.map(({ action, label, disabled: unavailable }) => (
                <Button
                  key={action}
                  label={label}
                  accessibilityLabel={`${label}: ${row.text}`}
                  size="compact"
                  tone="text"
                  disabled={disabled || unavailable}
                  onPress={() => void onAction({ id: row.id, action })}
                />
              ))}
              {threadId !== undefined && (
                <Button
                  label={openChat}
                  size="compact"
                  tone="text"
                  onPress={() =>
                    navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }))
                  }
                />
              )}
            </View>
          )}
        </View>
      ))}
    </SettingsSection>
  );
  return (
    <>
      <SettingsSection {...(empty === undefined ? {} : { footer: empty })}>
        <SettingsSwitchRow
          label={toggle.title}
          value={toggle.on}
          disabled={disabled}
          onValueChange={() => void onMode(toggle.input.mode)}
        />
      </SettingsSection>
      {groups.map(section)}
      {advanced.shown && (
        <Button
          label={advanced.title}
          accessibilityExpanded={open}
          size="compact"
          tone="text"
          onPress={() => setOpen(!open)}
        />
      )}
      {advanced.shown && open && (
        <>
          {localModel && (
            <SettingsSection
              separated
              {...(advanced.pastTasks === undefined ? {} : { footer: advanced.pastTasks })}
            >
              {advanced.toggles.map(({ title, description, on, disabled: unavailable, input }) => (
                <SettingsSwitchRow
                  key={title}
                  label={title}
                  subtitle={description}
                  value={on}
                  disabled={disabled || unavailable}
                  onValueChange={() =>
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
            </SettingsSection>
          )}
          {advanced.groups.map(section)}
        </>
      )}
    </>
  );
}
