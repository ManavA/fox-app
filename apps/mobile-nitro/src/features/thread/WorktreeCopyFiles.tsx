import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts/worktreeSetup";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

/** The question after a failed start, and the folders that were too large to copy without one. */
export function WorktreeCopyFiles({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: WorktreeSetupSnapshot;
}) {
  const m = useMessages();
  const theme = useTheme();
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
    const result = await runAtomCommand(appAtomRegistry, vcsEnvironment.copyWorktreeFiles, {
      environmentId,
      input: { threadId: snapshot.threadId, files, folders },
    });
    setBusy(false);
    if (result._tag === "Success") setAnswered((current) => new Set([...current, key]));
  };
  return (
    <View layout={{ marginTop: 12, gap: 4 }}>
      {offer.length > 0 ? (
        <>
          <Text fontSize={14} color={theme.foreground}>
            {m(msg("Copy these files into new copies"))}
          </Text>
          {offer.map(({ path }) => {
            const checked = !off.has(path);
            return (
              <Pressable
                key={path}
                onPress={() => {
                  if (busy) return;
                  setOff((current) => {
                    const next = new Set(current);
                    if (checked) next.add(path);
                    else next.delete(path);
                    return next;
                  });
                }}
                layout={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}
              >
                <View layout={{ width: 24, alignItems: "center" }}>
                  <Icon
                    name={checked ? "checkmark.circle.fill" : "circle"}
                    size={18}
                    color={checked ? theme.foreground : theme.iconMuted}
                  />
                </View>
                <Text
                  fontSize={14}
                  color={theme.foreground}
                  numberOfLines={1}
                  iosRenderer="label"
                  layout={{ flex: 1 }}
                >
                  {path}
                </Text>
              </Pressable>
            );
          })}
          <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 12 }}>
            <Button
              label={m(msg("Not now"))}
              tone="secondary"
              compact
              disabled={busy}
              onPress={() => void answer("", [], [])}
            />
            <Button
              label={m(msg("Copy"))}
              compact
              disabled={busy || chosen.length === 0}
              onPress={() => void answer("", chosen, [])}
            />
          </View>
        </>
      ) : null}
      {large.map(({ path, bytes }) => (
        <View
          key={path}
          layout={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}
        >
          <Text
            fontSize={14}
            color={theme.foreground}
            numberOfLines={1}
            iosRenderer="label"
            layout={{ flexShrink: 1 }}
          >
            {path}
          </Text>
          <Text fontSize={11} color={theme.secondary} layout={{ flex: 1 }}>
            {formatBytes(bytes)}
          </Text>
          <Button
            label={m(msg("Copy"))}
            tone="secondary"
            compact
            disabled={busy}
            onPress={() => void answer(path, [], [path])}
          />
        </View>
      ))}
    </View>
  );
}
