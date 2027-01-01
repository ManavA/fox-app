import { useSyntaxVisibility } from "./useSyntaxVisibility";
import {
  commandHighlightLanguage,
  withVisibleControlCharacters,
} from "@t3tools/client-runtime/work-log/command-label";
import {
  COMMAND_CHECK_MESSAGES,
  MAX_HIGHLIGHTED_COMMAND_LENGTH,
  type CommandCheckContext,
} from "@t3tools/client-runtime/work-log/command-syntax";
import { msg, useGT, useMessages } from "gt-react";
import { Suspense, use, useDeferredValue, useId, useState, type ReactNode } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { useCodePalette } from "../../lib/codeThemes";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { InlineButton } from "../ui/button";
import { HighlightedTokens } from "./HighlightedTokens";

const WORD_CLASS_NAME = "[overflow-wrap:anywhere]";

let embeddedScriptsModule:
  | Promise<typeof import("@t3tools/client-runtime/work-log/embedded-scripts")>
  | undefined;
function loadEmbeddedScripts() {
  embeddedScriptsModule ??= import("@t3tools/client-runtime/work-log/embedded-scripts");
  return embeddedScriptsModule;
}

// Match highlighted layout to prevent reflow when the grammar arrives.
function PlainWords({ code }: { code: string }) {
  if (code.length > MAX_HIGHLIGHTED_COMMAND_LENGTH) return code;
  return code.split(/(\s+)/u).map((part, index) =>
    index % 2 === 1 || part === "" ? (
      part
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- positions are stable for one string
      <span key={index} className={WORD_CLASS_NAME}>
        {part}
      </span>
    ),
  );
}

let commandSyntaxModule:
  | Promise<typeof import("@t3tools/client-runtime/work-log/command-syntax")>
  | undefined;
function loadCommandSyntax() {
  commandSyntaxModule ??= import("@t3tools/client-runtime/work-log/command-syntax");
  return commandSyntaxModule;
}

export function HighlightedCommand({
  code,
  theme,
  language = commandHighlightLanguage(code),
  context,
  codeLines,
  markedLines,
  breakAfterOperators = false,
}: {
  code: string;
  theme: "light" | "dark";
  language?: ReturnType<typeof commandHighlightLanguage>;
  context?: CommandCheckContext | undefined;
  codeLines?: boolean;
  markedLines?: readonly number[] | undefined;
  breakAfterOperators?: boolean;
}) {
  const { embeddedScripts } = use(loadEmbeddedScripts());
  const { commandSyntaxChecks, commandSyntaxRanges, hasCommandSyntaxGrammar } =
    use(loadCommandSyntax());
  const palette = useCodePalette(theme);
  const m = useMessages();
  const marks = commandSyntaxChecks(code, context, language).map(({ kind, start, end }) => ({
    start,
    end,
    reason: m(COMMAND_CHECK_MESSAGES[kind]),
  }));
  const embedded = embeddedScripts(code);
  const ranges = commandSyntaxRanges(code, embedded, language);
  const overlays = ranges.map(({ role, start, end }) => ({
    start,
    end,
    color:
      role === "expansion" || role === "variable"
        ? palette.shellVariable
        : role === "operator" || role === "redirect"
          ? palette.shellOperator
          : palette[role],
  }));
  return (
    <HighlightedTokens
      code={code}
      language={language}
      embedded={embedded.filter(hasCommandSyntaxGrammar)}
      overlays={overlays}
      theme={theme}
      wordClassName={codeLines ? undefined : WORD_CLASS_NAME}
      marks={marks}
      codeLines={codeLines ?? false}
      markedLines={markedLines}
      breakAfter={
        breakAfterOperators
          ? new Set(ranges.filter(({ role }) => role === "operator").map(({ end }) => end))
          : undefined
      }
    />
  );
}

export function InlineShellCommand({
  code,
  context,
  breakAfterOperators = false,
}: {
  code: string;
  breakAfterOperators?: boolean;
  context?: CommandCheckContext | undefined;
}) {
  const theme = useRenderedAppearance();
  const plain = <PlainWords code={code} />;
  const { visible, observe } = useSyntaxVisibility();
  const deferredCode = useDeferredValue(visible ? code : "", "");
  if (code.length > MAX_HIGHLIGHTED_COMMAND_LENGTH || !code.trim()) return plain;
  return (
    <span ref={observe}>
      {visible && deferredCode === code ? (
        <RenderErrorBoundary fallback={plain} resetKeys={[code]}>
          <Suspense fallback={plain}>
            <HighlightedCommand
              code={code}
              theme={theme}
              context={context}
              breakAfterOperators={breakAfterOperators}
            />
          </Suspense>
        </RenderErrorBoundary>
      ) : (
        plain
      )}
    </span>
  );
}

function CollapsibleCommand({ code, folded }: { code: string; folded: boolean }) {
  const gt = useGT();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const measure = (box: HTMLDivElement | null) => {
    if (!box) return;
    const update = () => setClipped(box.scrollHeight > box.clientHeight + 1);
    update();
    return observeResize(box, update);
  };
  if (folded) {
    return (
      <div className="min-w-0">
        <InlineButton tone="muted" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? gt`Hide command` : gt`Show command`}
        </InlineButton>
        {expanded ? (
          <div className="font-mono whitespace-pre-wrap wrap-anywhere text-foreground/85">
            <InlineShellCommand code={code} />
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div className="min-w-0 flex-1">
      <div
        id={id}
        ref={measure}
        className={cn(
          "font-mono whitespace-pre-wrap wrap-anywhere text-foreground/85",
          !expanded && "line-clamp-4",
        )}
      >
        <InlineShellCommand code={code} breakAfterOperators={expanded} />
      </div>
      {clipped || expanded ? (
        <InlineButton
          className="mt-1"
          tone="muted"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Show less` : gt`Show more`}
        </InlineButton>
      ) : null}
    </div>
  );
}

export function ShellCommandBlock({
  command,
  foldCommand = false,
  status,
  children,
}: {
  command: string | undefined;
  foldCommand?: boolean;
  status?: ReactNode;
  children: ReactNode;
}) {
  const m = useMessages();
  const code = withVisibleControlCharacters(command ?? "");
  const hasCommand = code.trim().length > 0;
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-(--output-background) [--output-background:var(--code-background)] text-(length:--font-size-code,var(--text-xs)) select-text terminal-look:rounded-none terminal-look:border-0 terminal-look:border-s terminal-look:[--output-background:var(--work-log-background,var(--background))]">
      {hasCommand || status ? (
        <div className="flex items-baseline gap-2 bg-foreground/5 px-3 py-1.5">
          {hasCommand ? (
            <>
              <span aria-hidden className="font-mono text-muted-foreground select-none">
                $
              </span>
              <CollapsibleCommand code={code} folded={foldCommand} />
            </>
          ) : null}
          {status}
        </div>
      ) : null}
      <div
        role="region"
        aria-label={m(msg("Output"))}
        className="border-t border-border px-3 py-1.5 font-mono whitespace-pre-wrap wrap-anywhere first:border-t-0 empty:hidden"
      >
        {children}
      </div>
    </div>
  );
}
