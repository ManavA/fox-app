import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts/worktreeSetup";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";

/** The question after a failed start, and the folders that were too large to copy without one. */
export function WorktreeCopyFiles({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: WorktreeSetupSnapshot;
}) {
  const gt = useGT();
  const send = useAtomCommand(vcsEnvironment.copyWorktreeFiles);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const offer = answered.has("") ? [] : (snapshot.copyOffer ?? []);
  const large = (snapshot.leftOutFiles ?? []).flatMap(({ path, bytes }) =>
    bytes === null || answered.has(path) ? [] : [{ path, bytes }],
  );
  if (offer.length === 0 && large.length === 0) return null;
  const chosen = offer.filter(({ path }) => !off.has(path)).map(({ path }) => path);
  const answer = async (key: string, files: string[], folders: string[]) => {
    setBusy(true);
    const result = await send({
      environmentId,
      input: { threadId: snapshot.threadId, files, folders },
    });
    setBusy(false);
    if (result._tag === "Success") setAnswered((current) => new Set([...current, key]));
  };
  return (
    <View className="mt-3">
      {offer.length > 0 ? (
        <>
          <Text className="py-2 text-sm">
            <T>Copy these files into new copies</T>
          </Text>
          {offer.map(({ path }) => {
            const checked = !off.has(path);
            return (
              <Pressable
                key={path}
                accessibilityRole="checkbox"
                accessibilityState={{ checked, disabled: busy }}
                accessibilityLabel={path}
                disabled={busy}
                onPress={() =>
                  setOff((current) => {
                    const next = new Set(current);
                    if (checked) next.add(path);
                    else next.delete(path);
                    return next;
                  })
                }
                className="min-h-11 flex-row items-center active:opacity-70"
                style={{ columnGap: 8 }}
              >
                <View className="w-6 items-center">
                  <SymbolView
                    name={checked ? "checkmark.circle.fill" : "circle"}
                    size={18}
                    tintColorClassName={checked ? "accent-foreground" : "accent-icon-muted"}
                  />
                </View>
                <Text numberOfLines={1} ellipsizeMode="middle" className="flex-1 text-sm">
                  {path}
                </Text>
              </Pressable>
            );
          })}
          <View className="flex-row justify-end gap-4 py-1">
            <Button
              label={gt`Not now`}
              tone="secondary"
              disabled={busy}
              onPress={() => void answer("", [], [])}
            />
            <Button
              label={gt`Copy`}
              disabled={busy || chosen.length === 0}
              onPress={() => void answer("", chosen, [])}
            />
          </View>
        </>
      ) : null}
      {large.map(({ path, bytes }) => (
        <View key={path} className="min-h-11 flex-row items-center" style={{ columnGap: 8 }}>
          <Text numberOfLines={1} ellipsizeMode="middle" className="shrink text-sm">
            {path}
          </Text>
          <Text className="flex-1 text-2xs text-foreground-secondary">{formatBytes(bytes)}</Text>
          <Button
            label={gt`Copy`}
            tone="secondary"
            accessibilityLabel={gt`Copy ${{ folder: path }} into this copy`}
            disabled={busy}
            onPress={() => void answer(path, [], [path])}
          />
        </View>
      ))}
    </View>
  );
}
