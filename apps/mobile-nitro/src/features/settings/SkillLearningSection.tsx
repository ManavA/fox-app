import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  createSkillLearningEnvironmentAtoms,
  skillLearningLabels,
  skillLearningMode,
  skillLearningModes,
  skillLearningRows,
  skillLearningSwitches,
} from "@t3tools/client-runtime/state/saved-skills";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { View } from "nitro-ui-renderer";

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
  if (!view) return null;

  const { mode } = view;
  const labels = skillLearningLabels(m, view);
  const rows = skillLearningRows(view, m);
  return (
    <>
      <GroupedSection {...(labels.description === undefined ? {} : { footer: labels.description })}>
        <MatrixListRow
          title={labels.title}
          value={labels.modes[mode]}
          disabled={disabled}
          {...(disabled
            ? {}
            : {
                menu: {
                  items: skillLearningModes.map((next) => ({
                    id: next,
                    title: labels.modes[next],
                    group: "",
                    on: next === mode,
                  })),
                  onSelect: async (id) => {
                    const next = skillLearningMode(id);
                    if (!next) return;
                    await runAtomCommand(appAtomRegistry, learning.setMode, {
                      environmentId,
                      input: { mode: next },
                    });
                    refresh();
                  },
                },
              })}
        />
      </GroupedSection>
      {mode !== "off" && (
        <GroupedSection>
          <MatrixListRow
            title={labels.localModel}
            {...(view.localModel === undefined
              ? {}
              : { value: view.localModel ?? labels.noLocalModel })}
          />
          <Button
            label={labels.testModel}
            compact
            tone="text"
            disabled={disabled}
            onPress={async () => {
              await runAtomCommand(appAtomRegistry, learning.act, {
                environmentId,
                input: { id: "0", action: "test-model" },
              });
              refresh();
            }}
          />
        </GroupedSection>
      )}
      {skillLearningSwitches(view, m).map(
        ({ title, description, action, disabled: unavailable }) => (
          <GroupedSection key={title} footer={description}>
            <MatrixListRow
              title={title}
              action={labels.actions[action]}
              disabled={disabled || unavailable}
              onPress={async () => {
                await runAtomCommand(appAtomRegistry, learning.act, {
                  environmentId,
                  input: { id: "0", action },
                });
                refresh();
              }}
            />
          </GroupedSection>
        ),
      )}
      {(mode !== "off" || rows.length > 0) && (
        <GroupedSection title={labels.learned} separated>
          {rows.length === 0 ? (
            <MatrixListRow title={labels.empty} dimmed />
          ) : (
            rows.map(({ threadId, ...row }) => (
              <View key={row.id} layout={{ paddingLeft: Math.min(row.depth, 8) * 12 }}>
                <MatrixListRow
                  title={row.change}
                  {...(threadId !== undefined
                    ? {
                        chevron: true,
                        onPress: () => openAppLink({ kind: "thread", environmentId, threadId }),
                      }
                    : {})}
                  note={{ tone: "muted", text: [row.proof ?? [], ...row.lines].flat().join("\n") }}
                />
                {row.acts.length > 0 && (
                  <View
                    layout={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      gap: 4,
                      paddingLeft: 12,
                      paddingBottom: 6,
                    }}
                  >
                    {row.acts.map(({ action, disabled: unavailable, label }) => (
                      <Button
                        key={action}
                        label={label ?? labels.actions[action]}
                        compact
                        tone="text"
                        disabled={disabled || unavailable}
                        onPress={async () => {
                          await runAtomCommand(appAtomRegistry, learning.act, {
                            environmentId,
                            input: { id: row.id, action },
                          });
                          refresh();
                        }}
                      />
                    ))}
                  </View>
                )}
              </View>
            ))
          )}
        </GroupedSection>
      )}
    </>
  );
}
