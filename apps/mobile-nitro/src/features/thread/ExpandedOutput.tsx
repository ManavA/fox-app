import {
  outputLineLink,
  outputTextSections,
  outputView,
  type OutputLine,
} from "@t3tools/client-runtime/work-log/output-view";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import { msg } from "gt-i18n";
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { copyText } from "../../platform/native.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useThreadLinkPress } from "./MessageMarkdown.tsx";

export function ExpandedOutput({
  text,
  command,
  directory,
  threadRef,
  renderMarkdown,
}: {
  readonly text: string;
  readonly command?: string | undefined;
  readonly directory: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly renderMarkdown: (text: string) => ReactNode;
}) {
  const m = useMessages();
  const theme = useTheme();
  const open = useThreadLinkPress(threadRef, directory);
  const [raw, setRaw] = useState(false);
  const deferred = useDeferredValue(raw ? "" : text, "");
  const view = useMemo(
    () => (deferred && deferred === text ? outputView(deferred, command) : null),
    [command, deferred, text],
  );
  return (
    <View layout={{ gap: 2 }}>
      <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button
          compact
          tone="text"
          label={raw ? m(msg("Rendered")) : m(msg("Raw"))}
          onPress={() => setRaw(!raw)}
        />
        <Button compact tone="text" label={m(msg("Copy"))} onPress={() => copyText(text)} />
      </View>
      {!raw && /[\x1b\u009b]/u.test(text) ? (
        <Text fontSize={12} lineHeight={16} color={theme.muted}>
          {terminalOutputPlainText(text)}
        </Text>
      ) : raw || !view ? (
        <OutputRow line={{ text }} />
      ) : (
        outputTextSections(view).map((section, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- section titles can repeat
          <View key={index}>
            {section.title ? <OutputRow line={{ text: section.title, role: "heading" }} /> : null}
            {section.markdown ? renderMarkdown(section.markdown) : null}
            {section.lines.map((line, lineIndex) => (
              // oxlint-disable-next-line react/no-array-index-key -- source lines can repeat
              <OutputRow key={lineIndex} line={line} open={open} />
            ))}
            {section.folds.map((fold, foldIndex) => (
              <OutputFold
                // oxlint-disable-next-line react/no-array-index-key -- identical records are distinct
                key={foldIndex}
                label={
                  fold.label === "passed"
                    ? m(msg("Passed"))
                    : fold.label === "library"
                      ? m(msg("Library frames"))
                      : fold.label
                }
                lines={fold.lines}
                openLink={open}
              />
            ))}
          </View>
        ))
      )}
    </View>
  );
}

function OutputFold({
  label,
  lines,
  openLink,
}: {
  label: string;
  lines: OutputLine[];
  openLink: (href: string) => void;
}) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Button
        compact
        tone="text"
        label={label}
        accessibilityExpanded={open}
        accessibilityValue={open ? m(msg("Open")) : m(msg("Closed"))}
        icon={open ? "chevron.down" : "chevron.right"}
        onPress={() => setOpen(!open)}
      />
      {open
        ? lines.map((line, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- source lines can repeat
            <OutputRow key={index} line={line} open={openLink} />
          ))
        : null}
    </View>
  );
}

function OutputRow({ line, open }: { line: OutputLine; open?: (href: string) => void }) {
  const theme = useTheme();
  const color =
    line.role === "error" ? theme.danger : line.role || line.path ? theme.foreground : theme.muted;
  const link = open ? outputLineLink(line) : undefined;
  const text = (
    <Text fontSize={12} lineHeight={16} color={link ? theme.primaryText : color}>
      {line.text}
    </Text>
  );
  return link && open ? <Pressable onPress={() => open(link.href)}>{text}</Pressable> : text;
}
