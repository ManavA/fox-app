import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { isMacPlatform } from "~/lib/utils";
import { readTransferredFiles, type WorkspaceFileDropEntry } from "../chat/workspaceFileDrop";

interface TerminalMessageBoxProps {
  readonly text: string;
  readonly sendShortcut: ClientSettings["sendShortcut"];
  readonly ready: boolean;
  readonly busy: boolean;
  readonly sending?: boolean;
  readonly onChange: (text: string) => void;
  readonly onClose: () => void;
  readonly onSubmit: (send: boolean) => void;
  readonly onFiles: (
    entries: readonly WorkspaceFileDropEntry[],
    insert: (paths: string) => boolean,
  ) => void;
}

export function TerminalMessageBox({
  text,
  sendShortcut,
  ready,
  busy,
  sending,
  onChange,
  onClose,
  onSubmit,
  onFiles,
}: TerminalMessageBoxProps) {
  const gt = useGT();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const canSend = ready && !busy && text.trim().length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the command opens and focuses the message editor
  useEffect(() => editorRef.current?.focus(), []);

  const attachFiles = (editor: HTMLTextAreaElement, entries: readonly WorkspaceFileDropEntry[]) => {
    const { selectionStart: start, selectionEnd: end } = editor;
    onFiles(entries, (paths) => {
      if (!editor.isConnected) return false;
      const from = Math.min(start, editor.value.length);
      const to = editor.value.slice(start, end) === text.slice(start, end) ? end : from;
      editor.setRangeText(paths, from, to, "end");
      onChange(editor.value);
      return true;
    });
  };

  return (
    <div className="shrink-0 space-y-1 border-t bg-background p-2">
      <Textarea
        ref={editorRef}
        aria-label={gt`Terminal message`}
        className="h-24"
        readOnly={sending ?? false}
        rows={3}
        value={text}
        onChange={(event) => onChange(event.currentTarget.value)}
        onPaste={(event) => {
          if (event.clipboardData.getData("text/plain")) return;
          const files = Array.from(event.clipboardData.files);
          if (files.length === 0) return;
          event.preventDefault();
          attachFiles(
            event.currentTarget,
            files.map((file) => ({ file, directory: false })),
          );
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.stopPropagation();
          const { entries, unreadyImages } = readTransferredFiles(event.dataTransfer);
          if (entries.length > 0 && unreadyImages === 0) attachFiles(event.currentTarget, entries);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
            return;
          }
          if (event.key !== "Enter") return;
          const mac = isMacPlatform(navigator.platform);
          const primaryModifier = mac ? event.metaKey : event.ctrlKey;
          if (event.altKey || (mac ? event.ctrlKey : event.metaKey)) return;
          if (event.shiftKey || primaryModifier !== composerRequiresModifier(sendShortcut, text)) {
            event.preventDefault();
            event.stopPropagation();
            if (!sending) {
              const editor = event.currentTarget;
              editor.setRangeText("\n", editor.selectionStart, editor.selectionEnd, "end");
              onChange(editor.value);
            }
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (canSend) onSubmit(true);
        }}
      />
      <div className="flex flex-wrap justify-end gap-1">
        {!ready && text ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void writeTextToClipboard(text).catch(() => {})}
          >
            {gt`Copy`}
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onClick={onClose}>{gt`Close`}</Button>
        <Button size="xs" variant="outline" disabled={!canSend} onClick={() => onSubmit(false)}>
          {gt`Insert without sending`}
        </Button>
        <Button size="xs" disabled={!canSend} onClick={() => onSubmit(true)}>{gt`Send`}</Button>
      </div>
    </div>
  );
}
