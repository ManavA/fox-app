import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { Notice } from "../../components/ui/Notice";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

/** Warns in a new chat whose folder holds the home folder, and with it the shell's start files. */
export function HomeFolderNotice(props: {
  readonly project: { readonly environmentId: EnvironmentId; readonly id: ProjectId } | null;
  readonly folder: string | null;
  readonly homeDirectory: string | undefined;
}) {
  const gt = useGT();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  if (
    props.project === null ||
    props.folder === null ||
    props.homeDirectory === undefined ||
    !isSameOrInsideProjectPath(props.folder, props.homeDirectory) ||
    !AsyncResult.isSuccess(preferences)
  ) {
    return null;
  }
  const key = scopedProjectKey(props.project.environmentId, props.project.id);
  if (preferences.value.homeFolderNoticeDismissed?.includes(key)) return null;
  return (
    <View className="pb-2">
      <Notice
        tone="warning"
        icon="exclamationmark.triangle"
        message={gt`Your home folder is in this project, so agents can change files that run when you open a terminal.`}
        dismissLabel={gt`Dismiss home folder warning`}
        onDismiss={() =>
          void savePreferences({
            transform: ({ homeFolderNoticeDismissed = [] }) => ({
              homeFolderNoticeDismissed: [...homeFolderNoticeDismissed, key],
            }),
          })
        }
      />
    </View>
  );
}
