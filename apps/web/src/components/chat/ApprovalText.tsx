import ChatMarkdown from "../ChatMarkdown";
import {
  type ApprovalTextPart,
  approvalTextParts,
  fullApprovalTextParts,
  approvalCommandPresentation,
  APPROVAL_SANDBOX_RETRY,
  type ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import { T, useMessages, useGT, plural, part as gtPart } from "gt-react";
import { useState } from "react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { InlineShellCommand } from "./ShellCommandBlock";

export function ApprovalRequestText({
  approval,
  label,
  fallback,
}: {
  approval: ThreadPendingApproval;
  label?: string | undefined;
  fallback: string;
}) {
  const m = useMessages();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const display = approvalCommandPresentation(approval);
  const command = approval.requestKind === "command";
  return (
    <>
      <ApprovalText
        text={display?.command ?? (approval.detail || fallback)}
        label={label}
        command={command}
        className={command ? undefined : "font-sans text-muted-foreground"}
      />
      {display?.directory ? (
        <small className="block font-mono text-muted-foreground wrap-anywhere">
          {display.directory}
        </small>
      ) : null}
      {display?.original !== undefined ? (
        <details
          className="text-muted-foreground"
          onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer">
            <T>Details</T>
          </summary>
          {detailsOpen ? (
            <>
              <ApprovalText text={display.original} command showAll />
              {display.cwd ? <ApprovalText text={display.cwd} showAll /> : null}
            </>
          ) : null}
        </details>
      ) : null}
      {approval.mayRetryWithoutSandbox ? (
        <p className="text-muted-foreground">{m(APPROVAL_SANDBOX_RETRY)}</p>
      ) : null}
    </>
  );
}

/**
 * What an approval asks to run, as it will run: characters a screen would not draw are shown by
 * name, and a note says when the text runs past its box. Text too long to show in full is shown
 * as its beginning and its end, with a note between them of how much is left out.
 */
export function ApprovalText({
  text,
  label,
  className,
  command = false,
  showAll = false,
}: {
  text: string;
  label?: string | undefined;
  className?: string | undefined;
  /** A shell command takes the code colors, unless it has characters to warn about. */
  command?: boolean;
  showAll?: boolean;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [clipped, setClipped] = useState(false);
  const [endClipped, setEndClipped] = useState(false);
  const { parts, tail, hiddenLength } = showAll
    ? fullApprovalTextParts(text)
    : approvalTextParts(text);
  const cut = hiddenLength > 0;
  return (
    <>
      <ApprovalTextBox
        parts={parts}
        command={command}
        label={label}
        className={className}
        detail={cut ? "cut" : "complete"}
        onClipped={setClipped}
      />
      {cut ? (
        <>
          <span className="block font-sans text-xs text-warning-foreground">
            {gt`${plural(
              { count: hiddenLength },
              {
                one: gtPart`… ${{ hidden: hiddenLength.toLocaleString(locale) }} character in the middle is not shown.`,
                other: gtPart`… ${{ hidden: hiddenLength.toLocaleString(locale) }} characters in the middle are not shown.`,
              },
            )} The text ends with:`}
          </span>
          <ApprovalTextBox
            parts={tail}
            command={command}
            className={className}
            detail="end"
            fromEnd
            onClipped={setEndClipped}
          />
          {clipped || endClipped ? (
            <span className="block font-sans text-xs text-warning-foreground">
              <T>Scroll each part to read all of it.</T>
            </span>
          ) : null}
        </>
      ) : clipped ? (
        <span className="block font-sans text-xs text-warning-foreground">
          <T>Scroll to read all of it.</T>
        </span>
      ) : null}
    </>
  );
}

function ApprovalTextBox({
  parts,
  label,
  className,
  command,
  detail,
  fromEnd = false,
  onClipped,
}: {
  parts: ReadonlyArray<ApprovalTextPart>;
  label?: string | undefined;
  className?: string | undefined;
  command: boolean;
  detail: "complete" | "cut" | "end";
  /** Opens scrolled to its last line: the end of the text is what this box is for. */
  fromEnd?: boolean;
  onClipped: (clipped: boolean) => void;
}) {
  const watch = (box: HTMLElement | null) => {
    if (!box) return;
    if (fromEnd) box.scrollTop = box.scrollHeight;
    const measure = () => onClipped(box.scrollHeight > box.clientHeight + 1);
    measure();
    return observeResize(box, measure);
  };
  const renderMarkdown = !command && parts.length === 1 && !parts[0]?.named;
  const Container = renderMarkdown ? "div" : "code";
  return (
    <Container
      ref={watch}
      aria-label={label}
      className={cn(
        "block max-h-40 min-w-0 overflow-auto whitespace-pre-wrap font-mono text-xs leading-5 text-foreground select-text! wrap-anywhere [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        className,
      )}
      data-approval-detail={detail}
      tabIndex={0}
    >
      {renderMarkdown ? (
        <ChatMarkdown
          agent
          cwd={undefined}
          text={parts[0]!.text}
          parseRawHtml={false}
          lineBreaks
          className="chat-markdown-quiet whitespace-normal font-sans"
        />
      ) : (
        parts.map((part, index) =>
          part.named ? (
            // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
            <span key={index} className="rounded-xs bg-warning-surface text-warning-foreground">
              {part.text}
            </span>
          ) : command && parts.length === 1 ? (
            <InlineShellCommand key="command" code={part.text} />
          ) : (
            part.text
          ),
        )
      )}
    </Container>
  );
}
