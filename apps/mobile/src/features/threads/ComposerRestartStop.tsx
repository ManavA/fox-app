import type { RestartStop } from "@t3tools/client-runtime/state/thread-execution";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

/** Shown while the thread's last run is the one a restart of the server cut short. */
export function ComposerRestartStop(props: {
  readonly stop: RestartStop;
  readonly onContinue: () => void;
  readonly onSendAgain: (text: string) => void;
}) {
  const { stop } = props;
  const gt = useGT();
  return (
    <View className="flex-row items-center gap-2 px-4 pb-2">
      <View className="min-w-0 flex-1">
        <Text className="text-xs text-foreground-muted">
          {gt`Fox restarted while this was running.`}
        </Text>
        {stop.action === "send-again" && stop.hasAttachments ? (
          <Text className="text-xs text-foreground-muted">{gt`Add the attachments again.`}</Text>
        ) : null}
      </View>
      <Button
        label={stop.action === "continue" ? gt`Continue` : gt`Send again`}
        tone="text"
        onPress={() =>
          stop.action === "continue" ? props.onContinue() : props.onSendAgain(stop.text)
        }
      />
    </View>
  );
}
