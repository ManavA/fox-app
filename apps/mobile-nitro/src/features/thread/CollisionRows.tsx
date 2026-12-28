import { useAtomValue } from "@effect/atom-react";
import { parseDiffFromFile } from "@pierre/diffs";
import { fileDiffRows, rowsToPatch } from "@t3tools/client-runtime/review-guide-tour";
import { clashesForThread, otherClashAgent } from "@t3tools/client-runtime/state/orchestration";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { getCachedNativeReviewDiffData } from "../review/nativeReviewDiffAdapter.ts";
import { ReviewDiffView } from "../review/ReviewDiffView.tsx";
import { buildReviewParsedDiff } from "../review/reviewModel.ts";

function useClashSnapshot(environmentId: EnvironmentId, threadId: ThreadId, group: boolean) {
  const result = useAtomValue(
    orchestrationEnvironment.swarm.subscribe({
      environmentId,
      input: group ? { threadId } : { clashesOnly: true },
    }),
  );
  return AsyncResult.getOrElse(result, () => null);
}

export function CollisionRows({
  environmentId,
  threadId,
  group = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly group?: boolean;
}) {
  const data = useClashSnapshot(environmentId, threadId, group);
  const clashes = clashesForThread(data, threadId, group);
  return (
    <ClashButtons
      environmentId={environmentId}
      threadId={threadId}
      group={group}
      clashes={clashes}
      pending={data?.clashScanPendingThreadIds?.includes(threadId) ?? false}
    />
  );
}

export function ClashButtons({
  environmentId,
  threadId,
  group,
  clashes,
  pending = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly group: boolean;
  readonly clashes: ReadonlyArray<CollisionClash>;
  readonly pending?: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  return (
    <>
      {pending ? (
        <View layout={{ paddingLeft: 20, paddingRight: 12, paddingVertical: 4 }}>
          <Text fontSize={12} color={theme.muted}>
            {m(msg("Clash scan incomplete"))}
          </Text>
        </View>
      ) : null}
      {clashes.map((clash) => (
        <Pressable
          key={clash.id}
          layout={{
            paddingLeft: 20,
            paddingRight: 12,
            paddingVertical: 4,
            gap: 6,
            flexDirection: "row",
            alignItems: "center",
          }}
          onPress={() =>
            navigation.navigate("ThreadCollision", { environmentId, threadId, id: clash.id, group })
          }
        >
          <Icon name="user.exclamation" size={12} color={theme.warningForeground} />
          <Text
            fontSize={12}
            color={theme.warningForeground}
            numberOfLines={1}
            layout={{ flex: 1 }}
          >
            {m(
              msg`Clashes with ${{ agent: otherClashAgent(clash, threadId) }}: ${{ symbol: clash.symbol }}`,
            )}
          </Text>
        </Pressable>
      ))}
    </>
  );
}

export function ThreadCollisionSheet() {
  const { environmentId, threadId, id, group } = useRoute()
    .params as DetailRoutes["ThreadCollision"];
  const m = useMessages();
  const theme = useTheme();
  const [telling, setTelling] = useState(false);
  const [told, setTold] = useState(false);
  const data = useClashSnapshot(environmentId, threadId, group);
  const clash = clashesForThread(data, threadId, group).find((entry) => entry.id === id);
  const allowed = useAtomValue(
    orchestrationEnvironment.swarm.tellClash.permissionAtom(environmentId),
  );
  if (clash === undefined) return null;
  return (
    <View layout={{ flex: 1, padding: 12, gap: 12 }} style={{ background: theme.sheet }}>
      <Text fontSize={15} color={theme.foreground}>
        {clash.symbol}
      </Text>
      <View layout={{ flex: 1, flexDirection: "row", gap: 8 }}>
        <CollisionDiff id={id} side={clash.left} />
        <CollisionDiff id={id} side={clash.right} />
      </View>
      <Button
        label={told ? m(msg("Told both")) : m(msg("Tell both"))}
        disabled={!allowed || telling || told}
        onPress={() => {
          setTelling(true);
          void runAtomCommand(appAtomRegistry, orchestrationEnvironment.swarm.tellClash, {
            environmentId,
            input: { id },
          })
            .then((result) => {
              if (result._tag === "Success") setTold(true);
            })
            .finally(() => setTelling(false));
        }}
      />
    </View>
  );
}

function CollisionDiff({
  id,
  side,
}: {
  readonly id: string;
  readonly side: CollisionClash["left"];
}) {
  const theme = useTheme();
  const m = useMessages();
  const patch = rowsToPatch(
    side.path,
    side.path,
    fileDiffRows(
      parseDiffFromFile(
        { name: side.path, contents: side.before },
        { name: side.path, contents: side.after },
      ),
    ),
  );
  const key = `${id}:${side.threadIds[0]}`;
  const data = getCachedNativeReviewDiffData({
    parsedDiff: buildReviewParsedDiff(patch, key, m),
    resolve: m,
  });
  return (
    <View layout={{ flex: 1, minWidth: 0, gap: 4 }}>
      <Text fontSize={13} color={theme.foreground} numberOfLines={1}>
        {side.title}
      </Text>
      <ReviewDiffView
        data={data}
        contentResetKey={key}
        collapsedFileIds={[]}
        viewedFileIds={[]}
        wordWrap={false}
      />
    </View>
  );
}
