import {
  createSkillLearningEnvironmentAtoms,
  skillLearningLabels,
  skillLearningModes,
  skillLearningRows,
  skillLearningSwitches,
} from "@t3tools/client-runtime/state/saved-skills";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { MatrixListRow } from "./components/EnvironmentMatrix";
import { SettingsSection } from "./components/SettingsSection";

const learning = createSkillLearningEnvironmentAtoms(connectionAtomRuntime);

export function SkillLearningSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const navigation = useNavigation();
  const query = useEnvironmentQuery(learning.view({ environmentId, input: {} }));
  const setMode = useAtomCommand(learning.setMode);
  const act = useAtomCommand(learning.act);
  const disabled = !useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  if (!query.data) return null;

  const { mode } = query.data;
  const labels = skillLearningLabels(m, query.data);
  const rows = skillLearningRows(query.data, m);
  return (
    <>
      <SettingsSection
        {...(labels.description === undefined ? {} : { footer: labels.description })}
      >
        <MatrixListRow
          title={labels.title}
          value={labels.modes[mode]}
          disabled={disabled}
          onPress={() =>
            Dialog.alert(
              labels.title,
              undefined,
              skillLearningModes.map((next) => ({
                text: labels.modes[next],
                onPress: async () => {
                  await setMode({ environmentId, input: { mode: next } });
                  query.refresh();
                },
              })),
              { cancelable: true },
            )
          }
        />
      </SettingsSection>
      {mode !== "off" && (
        <SettingsSection>
          <MatrixListRow
            title={labels.localModel}
            {...(query.data.localModel === undefined
              ? {}
              : {
                  value: query.data.localModel ?? labels.noLocalModel,
                })}
          />
          <Button
            label={labels.testModel}
            size="compact"
            tone="text"
            disabled={disabled}
            onPress={async () => {
              await act({ environmentId, input: { id: "0", action: "test-model" } });
              query.refresh();
            }}
          />
        </SettingsSection>
      )}
      {skillLearningSwitches(query.data, m).map(
        ({ title, description, action, disabled: unavailable }) => (
          <SettingsSection key={title} footer={description}>
            <MatrixListRow
              title={title}
              action={labels.actions[action]}
              disabled={disabled || unavailable}
              onPress={async () => {
                await act({ environmentId, input: { id: "0", action } });
                query.refresh();
              }}
            />
          </SettingsSection>
        ),
      )}
      {(mode !== "off" || rows.length > 0) && (
        <SettingsSection title={labels.learned} separated>
          {rows.length === 0 ? (
            <MatrixListRow title={labels.empty} dimmed />
          ) : (
            rows.map(({ threadId, ...row }) => (
              <View key={row.id} style={{ paddingStart: Math.min(row.depth, 8) * 12 }}>
                <MatrixListRow
                  title={row.change}
                  {...(threadId !== undefined
                    ? {
                        chevron: true,
                        onPress: () =>
                          navigation.dispatch(
                            StackActions.push("Thread", { environmentId, threadId }),
                          ),
                      }
                    : {})}
                  note={{ tone: "muted", text: [row.proof ?? [], ...row.lines].flat().join("\n") }}
                />
                {row.acts.length > 0 && (
                  <View className="flex-row flex-wrap gap-1 px-4 pb-2">
                    {row.acts.map(({ action, disabled: unavailable, label }) => (
                      <Button
                        key={action}
                        label={label ?? labels.actions[action]}
                        size="compact"
                        tone="text"
                        disabled={disabled || unavailable}
                        onPress={async () => {
                          await act({ environmentId, input: { id: row.id, action } });
                          query.refresh();
                        }}
                      />
                    ))}
                  </View>
                )}
              </View>
            ))
          )}
        </SettingsSection>
      )}
    </>
  );
}
