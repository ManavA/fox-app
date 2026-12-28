interface WorkspaceFileDragEvent {
  readonly dataTransfer: {
    readonly types: ReadonlyArray<string>;
    readonly files: Iterable<File>;
    readonly items?: Iterable<{
      readonly kind: string;
      readonly type?: string;
      getAsFile(): File | null;
      webkitGetAsEntry(): { readonly isDirectory: boolean } | null;
    }>;
    dropEffect: string;
  };
  readonly relatedTarget: EventTarget | null;
  readonly currentTarget: {
    contains(target: Node | null): boolean;
  };
  preventDefault(): void;
}

interface WorkspaceFileDropHost {
  setDragActive(active: boolean): void;
  addFiles?(files: File[]): void;
  addFolders?(folders: File[]): void;
  addEntries?(entries: WorkspaceFileDropEntry[]): void;
  onUnreadyImages?: (count: number) => void;
}

function isFileDrag(event: WorkspaceFileDragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

function movedWithinDropTarget(event: WorkspaceFileDragEvent): boolean {
  return event.relatedTarget !== null && event.currentTarget.contains(event.relatedTarget as Node);
}

export interface WorkspaceFileDropEntry {
  readonly file: File;
  readonly directory: boolean;
}

export function readTransferredFiles(
  dataTransfer: Pick<WorkspaceFileDragEvent["dataTransfer"], "files" | "items">,
): {
  entries: WorkspaceFileDropEntry[];
  /** Image items with no file yet, as Chromium offers a Universal Clipboard photo still on its way. */
  unreadyImages: number;
} {
  if (dataTransfer.items === undefined)
    return {
      entries: Array.from(dataTransfer.files, (file) => ({ file, directory: false })),
      unreadyImages: 0,
    };

  const entries: WorkspaceFileDropEntry[] = [];
  let unreadyImages = 0;
  for (const item of dataTransfer.items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file === null) {
      if (item.type?.toLowerCase().startsWith("image/")) unreadyImages += 1;
      continue;
    }
    entries.push({ file, directory: item.webkitGetAsEntry?.()?.isDirectory === true });
  }
  return { entries, unreadyImages };
}

export function splitTransferredFiles(dataTransfer: Parameters<typeof readTransferredFiles>[0]) {
  const { entries, unreadyImages } = readTransferredFiles(dataTransfer);
  return {
    files: entries.flatMap(({ file, directory }) => (directory ? [] : [file])),
    folders: entries.flatMap(({ file, directory }) => (directory ? [file] : [])),
    unreadyImages,
  };
}

export function makeWorkspaceFileDropHandlers(host: WorkspaceFileDropHost) {
  return {
    onDragEnter(event: WorkspaceFileDragEvent) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (movedWithinDropTarget(event)) return;
      host.setDragActive(true);
    },
    onDragOver(event: WorkspaceFileDragEvent) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      host.setDragActive(true);
    },
    onDragLeave(event: WorkspaceFileDragEvent) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (movedWithinDropTarget(event)) return;
      host.setDragActive(false);
    },
    onDrop(event: WorkspaceFileDragEvent) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      host.setDragActive(false);
      if (host.addEntries) {
        const { entries, unreadyImages } = readTransferredFiles(event.dataTransfer);
        if (unreadyImages > 0) host.onUnreadyImages?.(unreadyImages);
        else if (entries.length > 0) host.addEntries(entries);
        return;
      }
      const { files, folders, unreadyImages } = splitTransferredFiles(event.dataTransfer);
      if (files.length > 0) host.addFiles?.(files);
      if (folders.length > 0) host.addFolders?.(folders);
      if (unreadyImages > 0) host.onUnreadyImages?.(unreadyImages);
    },
  };
}
