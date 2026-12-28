import { parseDiffFromFile } from "@pierre/diffs";
import { fileDiffRows, rowsToPatch } from "@t3tools/client-runtime/review-guide-tour";
import { clashesForThread, otherClashAgent } from "@t3tools/client-runtime/state/orchestration";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveNativeReviewDiffView } from "../diffs/nativeReviewDiffSurface";
import { buildNativeReviewDiffData } from "../review/nativeReviewDiffAdapter";
import { buildReviewParsedDiff } from "../review/reviewModel";
import { useNativeReviewDiffBridge } from "../review/useNativeReviewDiffBridge";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const EMPTY_IDS: readonly string[] = [];

export function CollisionRows({
  environmentId,
  threadId,
  group = false,
  workerThreadIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly group?: boolean;
  readonly workerThreadIds?: ReadonlyArray<ThreadId>;
}) {
  const { data } = useEnvironmentQuery(
    orchestrationEnvironment.swarm.subscribe({
      environmentId,
      input: group ? { threadId } : { clashesOnly: true },
    }),
  );
  return (
    <>
      {data?.clashScanPendingThreadIds?.includes(threadId) ? (
        <Text className="px-5 text-xs text-foreground-muted">
          <T>Clash scan incomplete</T>
        </Text>
      ) : null}
      {clashesForThread(data, threadId, group, workerThreadIds).map((clash) => (
        <CollisionRow
          key={clash.id}
          environmentId={environmentId}
          threadId={threadId}
          clash={clash}
        />
      ))}
    </>
  );
}

function CollisionRow({
  environmentId,
  threadId,
  clash,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly clash: CollisionClash;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [telling, setTelling] = useState(false);
  const [told, setTold] = useState(false);
  const tell = useAtomCommand(orchestrationEnvironment.swarm.tellClash);
  const canTell = useAtomValue(
    orchestrationEnvironment.swarm.tellClash.permissionAtom(environmentId),
  );
  const label = gt`Clashes with ${{ agent: otherClashAgent(clash, threadId) }}: ${{ symbol: clash.symbol }}`;
  const close = () => setOpen(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        className="flex-row items-center gap-1.5 px-5 py-1"
        onPress={() => setOpen(true)}
      >
        <SymbolView
          name="user.exclamation"
          size={12}
          tintColorClassName="accent-warning-foreground"
          type="monochrome"
          accessible={false}
        />
        <Text className="min-w-0 flex-1 text-xs text-warning-foreground" numberOfLines={1}>
          {label}
        </Text>
      </Pressable>
      {open ? (
        <Modal visible presentationStyle="pageSheet" onRequestClose={close}>
          <View className="flex-1 bg-sheet">
            <SheetHeader title={label} onClose={close} />
            <View className="flex-1 flex-row">
              <CollisionDiff clashId={clash.id} side={clash.left} />
              <CollisionDiff clashId={clash.id} side={clash.right} />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !canTell || telling || told }}
              className="items-center p-4"
              disabled={!canTell || telling || told}
              onPress={async () => {
                setTelling(true);
                try {
                  if ((await tell({ environmentId, input: { id: clash.id } }))._tag === "Success")
                    setTold(true);
                } finally {
                  setTelling(false);
                }
              }}
            >
              <Text className="text-base text-foreground">
                {told ? gt`Told both` : gt`Tell both`}
              </Text>
            </Pressable>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

function CollisionDiff({
  clashId,
  side,
}: {
  readonly clashId: string;
  readonly side: CollisionClash["left"];
}) {
  const m = useMessages();
  const locale = useLocale();
  const { nativeReviewDiffStyle } = useAppearanceCodeSurface();
  const { themeAppearance } = useAppearancePreferences();
  const [NativeDiff] = useState(() => resolveNativeReviewDiffView());
  const diff = rowsToPatch(
    side.path,
    side.path,
    fileDiffRows(
      parseDiffFromFile(
        { name: side.path, contents: side.before },
        { name: side.path, contents: side.after },
      ),
    ),
  );
  const key = `${clashId}:${side.threadIds[0]}`;
  const data = buildNativeReviewDiffData({
    parsedDiff: buildReviewParsedDiff(diff, key, m),
    locale,
    resolve: m,
  });
  const bridge = useNativeReviewDiffBridge({
    threadKey: null,
    sectionId: key,
    diff,
    data,
    collapsedFileIds: EMPTY_IDS,
    viewedFileIds: EMPTY_IDS,
    selectedRowIds: EMPTY_IDS,
    canHighlight: true,
  });
  return (
    <View className="min-w-0 flex-1 border-border-subtle border-r">
      <Text className="px-3 py-2 text-sm text-foreground" numberOfLines={1}>
        {side.title}
      </Text>
      {NativeDiff ? (
        <NativeDiff
          appearanceScheme={themeAppearance}
          rowHeight={nativeReviewDiffStyle.rowHeight}
          contentWidth={2800}
          style={{ flex: 1 }}
          rowsJson={bridge.rowsJson}
          themeJson={bridge.themeJson}
          styleJson={bridge.styleJson}
          tokensPatchJson={bridge.tokensPatchJson}
          tokensResetKey={bridge.tokensResetKey}
          onDebug={bridge.onDebug}
        />
      ) : null}
    </View>
  );
}
