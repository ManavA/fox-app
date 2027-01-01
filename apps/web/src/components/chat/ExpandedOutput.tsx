import {
  jsonRecordPreview,
  orderedJsonEntries,
  outputFileHref,
  outputFilePathKind,
  outputLineLink,
  outputTextMarks,
  outputView,
  type JsonValue,
  type OutputLine,
  type OutputView,
} from "@t3tools/client-runtime/work-log/output-view";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  Suspense,
  use,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { useCodePalette } from "../../lib/codeThemes";
import { useProjectPathSearch } from "../../state/queries";
import ChatMarkdown from "../ChatMarkdown";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { InlineButton } from "../ui/button";
import { CommandOutputText } from "./CommandOutputText";
import { InlineShellCommand } from "./ShellCommandBlock";
import { outputExcerpt } from "./TimelineStepRow.logic";
import { HighlightedTokens } from "./HighlightedTokens";
import { useSyntaxVisibility } from "./useSyntaxVisibility";
import { TerminalSessionContext } from "./timelineRowContext";
import { markdownUrlTransform } from "./markdownUrlTransform";

type LinkContext = Pick<ComponentProps<typeof ChatMarkdown>, "cwd" | "threadRef">;
type Palette = ReturnType<typeof useCodePalette>;
type Block = Exclude<OutputView, { kind: "sections" }>;
const OUTPUT_PREVIEW = { head: 10, tail: 10 };

export function ExpandedOutput({
  text,
  command,
  running = false,
  cwd,
  threadRef,
}: {
  text: string;
  command?: string | undefined;
  running?: boolean;
  cwd?: string | undefined;
  threadRef?: LinkContext["threadRef"];
}) {
  const gt = useGT();
  const messages = useMessages();
  const appearance = useRenderedAppearance();
  const palette = useCodePalette(appearance);
  const { visible, observe } = useSyntaxVisibility();
  const [raw, setRaw] = useState(false);
  const [result, setResult] = useState<{
    text: string;
    command: string | undefined;
    view: OutputView;
  }>();
  const copyButton = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => showAnchoredCopyErrorToast(copyButton, error, messages),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read only settled, visible output during browser idle time.
  useEffect(() => {
    if (
      !visible ||
      raw ||
      running ||
      !text ||
      (result?.text === text && result.command === command)
    )
      return;
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(
        () => setResult({ text, command, view: outputView(text, command) }),
        { timeout: 250 },
      );
      return () => cancelIdleCallback(id);
    }
    const id = window.setTimeout(
      () => setResult({ text, command, view: outputView(text, command) }),
      0,
    );
    return () => window.clearTimeout(id);
  }, [command, raw, result, running, text, visible]);
  const view =
    !raw && !running && result?.text === text && result.command === command ? result.view : null;
  const context = { cwd, threadRef };
  return (
    <div
      ref={observe}
      data-output-view={view?.kind}
      className="min-w-0 whitespace-pre-wrap wrap-anywhere"
    >
      {text ? (
        <div className="sticky top-0 z-1 flex items-center justify-end gap-2 bg-(--output-background,var(--background)) font-sans select-none">
          {!running ? (
            <InlineButton
              aria-pressed={raw}
              tone="muted"
              onClick={() => setRaw(!raw)}
            >{gt`Raw`}</InlineButton>
          ) : null}
          <InlineButton ref={copyButton} tone="muted" onClick={() => copyToClipboard(text)}>
            {isCopied ? gt`Copied` : gt`Copy`}
          </InlineButton>
        </div>
      ) : null}
      {raw ? (
        <FoldedText text={text} raw />
      ) : !view ? (
        running ? (
          <CommandOutputText text={text} inference={false} />
        ) : (
          <FoldedText text={text} />
        )
      ) : view.kind === "sections" ? (
        view.sections.map((section, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- sections are ordered source slices
          <section key={index} className="my-2 min-w-0">
            <div className="mb-0.5 font-sans font-medium" style={{ color: palette.heading }}>
              {section.title}
            </div>
            <OutputBlock
              view={section.view}
              context={context}
              palette={palette}
              appearance={appearance}
            />
          </section>
        ))
      ) : (
        <OutputBlock view={view} context={context} palette={palette} appearance={appearance} />
      )}
    </div>
  );
}

function OutputBlock({
  view,
  context,
  palette,
  appearance,
}: {
  view: Block;
  context: LinkContext;
  palette: Palette;
  appearance: "light" | "dark";
}) {
  switch (view.kind) {
    case "ansi":
      return <FoldedText text={view.text} />;
    case "markdown":
      return (
        <ChatMarkdown
          {...context}
          agent
          text={view.text}
          parseRawHtml={false}
          className="chat-markdown-quiet whitespace-normal font-sans text-xs text-muted-foreground"
        />
      );
    case "json":
    case "jsonl":
      return (
        <div className="whitespace-pre-wrap">
          <FoldedRows
            rows={view.records}
            renderRow={(record, index) => (
              <JsonNode
                key={index}
                value={record}
                depth={0}
                foldRoot={view.kind === "jsonl"}
                palette={palette}
              />
            )}
          />
        </div>
      );
    case "table":
      return (
        <div className="overflow-x-auto">
          <table className="w-max max-w-full border-collapse text-start whitespace-normal">
            <thead>
              <tr>
                {view.rows[0]?.map((cell, index) => (
                  <th
                    // oxlint-disable-next-line react/no-array-index-key -- table columns can have duplicate labels
                    key={index}
                    scope="col"
                    className="border-b border-border px-2 py-0.5 text-start font-medium"
                    style={{ color: palette.heading }}
                  >
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <FoldedRows
                rows={view.rows.slice(1)}
                controlColumns={view.rows[0]?.length}
                renderRow={(row, index) => (
                  <tr key={index}>
                    {row.map((cell, column) => (
                      <td
                        // oxlint-disable-next-line react/no-array-index-key -- source cells can repeat
                        key={column}
                        className="max-w-96 border-b border-border/60 px-2 py-0.5 align-top wrap-anywhere"
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                )}
              />
            </tbody>
          </table>
        </div>
      );
    case "source":
    case "yaml":
    case "toml":
    case "html":
    case "xml":
      return <FoldedSource text={view.text} language={view.language} appearance={appearance} />;
    case "plain":
      return (
        <FoldedText
          text={view.text}
          render={
            view.text.length > 12_000
              ? undefined
              : (text) => <MarkedText text={text} context={context} palette={palette} plain />
          }
        />
      );
    default:
      if (!("lines" in view)) return null;
      return (
        <OutputLines kind={view.kind} lines={view.lines} context={context} palette={palette} />
      );
  }
}

function OutputFold({
  count,
  expanded,
  toggle,
}: {
  count: number;
  expanded: boolean;
  toggle: () => void;
}) {
  const gt = useGT();
  return (
    <InlineButton className="my-1" tone="muted" aria-expanded={expanded} onClick={toggle}>
      {expanded
        ? gt`Show less`
        : gt`${plural(
            { count },
            { one: part`Show ${{ count }} more line`, other: part`Show ${{ count }} more lines` },
          )}`}
    </InlineButton>
  );
}

function FoldedRows<A>({
  rows,
  renderRow,
  controlColumns,
}: {
  rows: readonly A[];
  renderRow: (row: A, index: number) => ReactNode;
  controlColumns?: number | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const hidden = rows.length - OUTPUT_PREVIEW.head - OUTPUT_PREVIEW.tail;
  if (hidden <= 2) return rows.map(renderRow);
  const control = (
    <OutputFold count={hidden} expanded={expanded} toggle={() => setExpanded(!expanded)} />
  );
  const tailStart = rows.length - OUTPUT_PREVIEW.tail;
  return (
    <>
      {(expanded ? rows : rows.slice(0, OUTPUT_PREVIEW.head)).map(renderRow)}
      {controlColumns === undefined ? (
        control
      ) : (
        <tr>
          <td colSpan={controlColumns}>{control}</td>
        </tr>
      )}
      {!expanded
        ? rows.slice(tailStart).map((row, index) => renderRow(row, tailStart + index))
        : null}
    </>
  );
}

function FoldedSource({
  text,
  language,
  appearance,
}: {
  text: string;
  language: string;
  appearance: "light" | "dark";
}) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split("\n").length;
  const tailStart = lines - OUTPUT_PREVIEW.tail;
  const hidden = tailStart - OUTPUT_PREVIEW.head;
  const control =
    hidden > 2 ? (
      <OutputFold count={hidden} expanded={expanded} toggle={() => setExpanded(!expanded)} />
    ) : null;
  const fallback = <FoldedText text={text} />;
  return (
    <RenderErrorBoundary fallback={fallback} resetKeys={[text, language]}>
      <Suspense fallback={fallback}>
        <HighlightedTokens
          code={text}
          language={language}
          theme={appearance}
          fold={
            !expanded && control
              ? { start: OUTPUT_PREVIEW.head, end: tailStart, control }
              : undefined
          }
        />
        {expanded ? control : null}
      </Suspense>
    </RenderErrorBoundary>
  );
}

function FoldedText({
  text,
  raw,
  render,
}: {
  text: string;
  raw?: boolean;
  render?: ((text: string) => ReactNode) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const excerpt = outputExcerpt(
    raw ? text : text.replaceAll("\u009b", "\x1b["),
    OUTPUT_PREVIEW,
    !raw,
  );
  const content =
    render ??
    (raw
      ? (value: string) => value
      : (value: string) => <CommandOutputText text={value} inference={false} />);
  if (excerpt.hidden === 0) return <div>{content(text)}</div>;
  const toggle = (
    <OutputFold count={excerpt.hidden} expanded={expanded} toggle={() => setExpanded(!expanded)} />
  );
  return expanded ? (
    <>
      <div>{content(text)}</div>
      {toggle}
    </>
  ) : (
    <>
      <div>{content(excerpt.head)}</div>
      {toggle}
      <div>{content(excerpt.tail)}</div>
    </>
  );
}

function OutputLink({
  label,
  href,
  context,
}: {
  label: string;
  href: string;
  context: LinkContext;
}) {
  const safeHref = markdownUrlTransform(href);
  if (!safeHref) return label;
  return (
    <ChatMarkdown
      {...context}
      inline
      text={label}
      tree={{
        type: "root",
        children: [
          {
            type: "element",
            tagName: "a",
            properties: { href: safeHref, dataOutputLink: "" },
            children: [{ type: "text", value: label }],
          },
        ],
      }}
    />
  );
}

function OutputFileLink({
  path,
  label,
  context,
}: {
  path: string;
  label: string;
  context: LinkContext;
}) {
  const kind = outputFilePathKind(path);
  if (kind === "direct")
    return <OutputLink label={label} href={outputFileHref(path)} context={context} />;
  if (kind === "verify" && context.threadRef && context.cwd) {
    return <VerifiedOutputFile path={path} label={label} context={context} />;
  }
  return label;
}

function VerifiedOutputFile({
  path,
  label,
  context,
}: {
  path: string;
  label: string;
  context: LinkContext;
}) {
  const { entries, searchedTarget } = useProjectPathSearch(
    {
      environmentId: context.threadRef?.environmentId ?? null,
      cwd: context.cwd ?? null,
      query: path,
      kind: "file",
    },
    10,
  );
  const found =
    searchedTarget.environmentId === context.threadRef?.environmentId &&
    searchedTarget.cwd === context.cwd &&
    entries.some((entry) => entry.path === path);
  return found ? <OutputLink label={label} href={outputFileHref(path)} context={context} /> : label;
}

function MarkedText({
  text,
  palette,
  context,
  plain = false,
}: {
  text: string;
  palette: Palette;
  context: LinkContext;
  plain?: boolean;
}) {
  const terminalSession = use(TerminalSessionContext);
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const mark of outputTextMarks(text)) {
    const prefix = text.slice(offset, mark.start);
    const label = text.slice(mark.start, mark.end);
    const tally =
      terminalSession && /^(?:passed|failed)$/iu.test(label)
        ? /\b(\d+)[ \t]+$/u.exec(prefix)
        : null;
    if (tally) {
      parts.push(prefix.slice(0, tally.index));
      const tone =
        Number(tally[1]) === 0
          ? "text-muted-foreground"
          : mark.role === "success"
            ? "text-success"
            : "text-destructive";
      parts.push(
        <span key={mark.start} className={tone}>
          {tally[0]}
          {label}
        </span>,
      );
      offset = mark.end;
      continue;
    }
    parts.push(prefix);
    if (mark.role === "path") {
      parts.push(<OutputFileLink key={mark.start} path={label} label={label} context={context} />);
    } else if (mark.role === "url") {
      parts.push(<OutputLink key={mark.start} context={context} label={label} href={label} />);
    } else if (plain) {
      parts.push(label);
    } else {
      const color = {
        error: palette.removed,
        warning: palette.flag,
        success: palette.added,
        info:
          terminalSession && text.trim() === label && /^[\d.]+ ?ms$/u.test(label)
            ? "var(--muted-foreground)"
            : palette.number,
      }[mark.role];
      parts.push(
        <span key={mark.start} style={{ color }}>
          {label}
        </span>,
      );
    }
    offset = mark.end;
  }
  parts.push(text.slice(offset));
  return parts;
}

function OutputLines({
  kind,
  lines,
  context,
  palette,
}: {
  kind: string;
  lines: OutputLine[];
  context: LinkContext;
  palette: Palette;
}) {
  const gt = useGT();
  const colors = {
    heading: palette.heading,
    info: palette.type,
    success: palette.added,
    warning: palette.flag,
    error: palette.removed,
  };
  const renderLine = (line: OutputLine, index: number) => {
    const link = outputLineLink(line);
    const from = link?.start ?? 0;
    const to = link?.end ?? line.text.length;
    const tail = line.text.slice(to);
    const matchParts = line.match ? tail.split(line.match) : null;
    const shownMatches =
      matchParts && matchParts.length > 81
        ? [...matchParts.slice(0, 80), matchParts.slice(80).join(line.match)]
        : matchParts;
    const equals = kind === "env" ? line.text.indexOf("=") : -1;
    const color = line.role ? colors[line.role] : undefined;
    const labelStart = line.roleLabel === undefined ? -1 : line.text.indexOf(line.roleLabel);
    const labelEnd = labelStart + (line.roleLabel?.length ?? 0);
    const rolePrefix =
      labelStart >= 0 ? (
        <>
          {line.text.slice(0, labelStart)}
          <span style={{ color }}>{line.roleLabel}</span>
          {line.text.slice(labelEnd, link ? from : undefined)}
        </>
      ) : null;
    return (
      <div
        key={index}
        className="min-h-lh"
        style={line.roleLabel === undefined ? { color } : undefined}
      >
        {line.shell !== undefined ? (
          <>
            {line.text.slice(0, line.text.length - line.shell.length)}
            <InlineShellCommand code={line.shell} />
          </>
        ) : link ? (
          <>
            {kind === "listing" ? (
              <span style={{ color: palette.comment }}>{line.text.slice(0, from)}</span>
            ) : (
              (rolePrefix ?? line.text.slice(0, from))
            )}
            {line.diagnostic ? (
              <OutputLink context={context} label={line.text.slice(from, to)} href={link.href} />
            ) : (
              <OutputFileLink
                context={context}
                label={line.text.slice(from, to)}
                path={link.path}
              />
            )}
            {shownMatches && shownMatches.length > 1 && line.match
              ? shownMatches.map((part, index) =>
                  index === 0 ? (
                    part
                  ) : (
                    // oxlint-disable-next-line react/no-array-index-key -- literal matches can repeat
                    <span key={index}>
                      <mark className="rounded-xs bg-foreground/15 text-inherit">{line.match}</mark>
                      {part}
                    </span>
                  ),
                )
              : tail}
          </>
        ) : equals > 0 ? (
          <>
            <span style={{ color: palette.variable }}>{line.text.slice(0, equals)}</span>
            <span style={{ color: palette.operator }}>=</span>
            <span style={{ color: palette.string }}>{line.text.slice(equals + 1)}</span>
          </>
        ) : (
          (rolePrefix ?? <MarkedText text={line.text} context={context} palette={palette} />)
        )}
      </div>
    );
  };
  const ordinary = lines.filter((line) => !line.fold);
  const passed = lines.filter((line) => line.fold === "passed");
  const library = lines.filter((line) => line.fold === "library");
  return (
    <>
      <FoldedRows rows={ordinary} renderRow={renderLine} />
      {passed.length ? (
        <details>
          <summary className="cursor-pointer">{gt`${{ count: passed.length }} passed`}</summary>
          {passed.map(renderLine)}
        </details>
      ) : null}
      {library.length ? (
        <details>
          <summary className="cursor-pointer">
            {gt`Library frames`} · {library.length}
          </summary>
          {library.map(renderLine)}
        </details>
      ) : null}
    </>
  );
}

function JsonNode({
  value,
  palette,
  depth,
  foldRoot,
}: {
  value: JsonValue;
  palette: Palette;
  depth: number;
  foldRoot?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (value === null || typeof value !== "object") {
    return (
      <span
        style={{
          color:
            typeof value === "string"
              ? palette.string
              : typeof value === "number"
                ? palette.number
                : palette.keyword,
        }}
      >
        {typeof value === "string" ? (
          <>
            {'"'}
            {value}
            {'"'}
          </>
        ) : (
          String(value)
        )}
      </span>
    );
  }
  const array = Array.isArray(value);
  const start = array ? "[" : "{";
  const end = array ? "]" : "}";
  const entries = array
    ? value.slice(0, 100).map((field, index) => [String(index), field] as const)
    : orderedJsonEntries(value);
  if (depth >= 16 || entries.length === 0)
    return (
      <span>
        {start}
        {entries.length ? "…" : ""}
        {end}
      </span>
    );
  const fields = (
    <div className="border-s border-border/60 ps-2">
      <FoldedRows
        rows={entries.slice(0, 100)}
        renderRow={([key, field]) => (
          <div key={key} className="wrap-anywhere">
            {!array ? (
              <>
                <span style={{ color: palette.property }}>{JSON.stringify(key)}</span>
                {": "}
              </>
            ) : null}
            <JsonNode value={field} palette={palette} depth={depth + 1} />
          </div>
        )}
      />
      {(array ? value.length : entries.length) > 100 ? "…" : null}
    </div>
  );
  if (depth === 0 && !foldRoot)
    return (
      <>
        {start}
        {fields}
        {end}
      </>
    );
  const preview = foldRoot
    ? jsonRecordPreview(value)
    : `${start} ${array ? value.length : entries.length} ${end}`;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer truncate" style={{ color: palette.property }}>
        {preview}
      </summary>
      {open ? fields : null}
    </details>
  );
}
