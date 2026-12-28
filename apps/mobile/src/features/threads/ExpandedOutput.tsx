import {
  outputLineLink,
  outputTextSections,
  outputView,
  type OutputLine,
} from "@t3tools/client-runtime/work-log/output-view";
import { TERMINAL_PALETTES, terminalOutputSpans } from "@t3tools/shared/terminalOutput";
import { useGT } from "gt-react-native";
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";

type Props = {
  readonly text: string;
  readonly command?: string | undefined;
  readonly running?: boolean | undefined;
  readonly appearance: "light" | "dark";
  readonly renderMarkdown?: ((text: string) => ReactNode) | undefined;
};

export function ExpandedOutput({ text, command, running, appearance, renderMarkdown }: Props) {
  const gt = useGT();
  const [raw, setRaw] = useState(false);
  const deferred = useDeferredValue(running || raw ? "" : text, "");
  const view = useMemo(
    () => (deferred && deferred === text ? outputView(deferred, command) : null),
    [command, deferred, text],
  );
  const terminal = !raw && /[\x1b\u009b]/u.test(text);
  return (
    <View className="gap-0.5">
      <View className="flex-row justify-end">
        {running ? null : (
          <Button tone="text" label={raw ? gt`Rendered` : gt`Raw`} onPress={() => setRaw(!raw)} />
        )}
        <Button tone="text" label={gt`Copy`} onPress={() => void tryCopyTextWithHaptic(text)} />
      </View>
      {terminal ? (
        <Text selectable className="font-mono text-2xs text-foreground-muted">
          {terminalOutputSpans(text.replaceAll("\t", "    "), TERMINAL_PALETTES[appearance]).map(
            (span, index) =>
              span.style === null ? (
                span.text
              ) : (
                // oxlint-disable-next-line react/no-array-index-key -- spans are ordered pieces of terminal output
                <Text key={index} style={span.style}>
                  {span.text}
                </Text>
              ),
          )}
        </Text>
      ) : raw || !view ? (
        <OutputRow line={{ text }} />
      ) : (
        outputTextSections(view).map((section, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- section titles can repeat within one command
          <View key={index}>
            {section.title ? <OutputRow line={{ text: section.title, role: "heading" }} /> : null}
            {section.markdown
              ? (renderMarkdown?.(section.markdown) ?? (
                  <OutputRow line={{ text: section.markdown }} />
                ))
              : null}
            {section.lines.map((line, lineIndex) => (
              // oxlint-disable-next-line react/no-array-index-key -- command output lines can repeat
              <OutputRow key={lineIndex} line={line} renderMarkdown={renderMarkdown} />
            ))}
            {section.folds.map((fold, foldIndex) => (
              <OutputFold
                // oxlint-disable-next-line react/no-array-index-key -- identical records are distinct
                key={foldIndex}
                label={
                  fold.label === "passed"
                    ? gt`Passed`
                    : fold.label === "library"
                      ? gt`Library frames`
                      : fold.label
                }
                lines={fold.lines}
                renderMarkdown={renderMarkdown}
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
  renderMarkdown,
}: {
  label: string;
  lines: OutputLine[];
  renderMarkdown: Props["renderMarkdown"];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Button
        tone="text"
        label={label}
        accessibilityExpanded={open}
        accessibilityCollapsedLabel={gt`Closed`}
        onPress={() => setOpen(!open)}
      />
      {open
        ? lines.map((line, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- command output lines can repeat
            <OutputRow key={index} line={line} renderMarkdown={renderMarkdown} />
          ))
        : null}
    </View>
  );
}

function OutputRow({
  line,
  renderMarkdown,
}: {
  line: OutputLine;
  renderMarkdown?: Props["renderMarkdown"];
}) {
  const link = renderMarkdown ? outputLineLink(line) : undefined;
  if (link && renderMarkdown) {
    const literal = (text: string) =>
      text.replace(/[&<>"'`*_~[\]\\]/gu, (character) => `&#${character.codePointAt(0)};`);
    const href = link.href.replace(/[ <>\r\n]/gu, (character) => encodeURIComponent(character));
    return renderMarkdown(
      `${literal(line.text.slice(0, link.start))}[${literal(line.text.slice(link.start, link.end))}](<${href}>)${literal(line.text.slice(link.end))}`,
    );
  }
  const color =
    line.role === "error"
      ? "text-danger"
      : line.role === "success"
        ? "text-success"
        : line.role || line.path
          ? "text-foreground"
          : "text-foreground-muted";
  return (
    <Text selectable className={`font-mono text-2xs leading-normal ${color}`}>
      {line.text.replaceAll("\t", "    ")}
    </Text>
  );
}
