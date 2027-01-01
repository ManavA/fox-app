import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { filterFilesystemBrowseEntries } from "@t3tools/client-runtime/state/filesystem";
import {
  appendBrowsePathSegment,
  getBrowseDirectoryPath,
  getBrowseLeafPathSegment,
  getBrowseParentPath,
  hasTrailingPathSeparator,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import { resolvePastedPath } from "@t3tools/shared/path";
import { T, useGT, useMessages } from "gt-react";
import { CornerLeftUpIcon, FolderIcon, FolderOpenIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { filesystemEnvironment, useFilesystemReadAccess } from "../../../state/filesystem";
import { useEnvironmentQuery } from "../../../state/query";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";

const HOME = "~/";

/** The folder a typed path stands for, or null while it is the home folder or not found. */
export interface ChosenFolder {
  readonly path: string;
  readonly name: string;
}

const row =
  "flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-start text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** Recent folders, and a path field over the folders inside it. */
export function FolderChooser({
  environmentId,
  initialPath = HOME,
  recent,
  disabled,
  anyFolder = false,
  onChange,
  onOpen,
  onPickNative,
  onClone,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialPath?: string;
  readonly recent: ReadonlyArray<ChosenFolder>;
  readonly disabled: boolean;
  /** Also gives the home folder, "/", and a path whose folder is not read yet. */
  readonly anyFolder?: boolean;
  readonly onChange: (folder: ChosenFolder | null) => void;
  readonly onOpen: (folder: ChosenFolder) => void;
  /** The computer's own folder window, where Fox can open one. */
  readonly onPickNative: (() => void) | null;
  readonly onClone: (() => void) | null;
}) {
  const gt = useGT();
  const access = useFilesystemReadAccess(environmentId, useMessages());
  const [path, setPath] = useState(initialPath);
  const directory = getBrowseDirectoryPath(path);
  const typed = hasTrailingPathSeparator(path) ? "" : getBrowseLeafPathSegment(path);
  const query = useEnvironmentQuery(
    access.canReadFiles && /[\\/]/.test(directory)
      ? filesystemEnvironment.browse({ environmentId, input: { partialPath: directory } })
      : null,
  );
  const entries = query.data?.entries ?? [];
  const { visibleEntries, exactEntry } = filterFilesystemBrowseEntries(entries, typed);
  const parent = getBrowseParentPath(directory);

  const go = (next: string) => {
    setPath(next);
    const inside = hasTrailingPathSeparator(next) && (anyFolder || (next !== HOME && next !== "/"));
    onChange(inside ? { path: next, name: inferProjectTitleFromPath(next) } : null);
  };
  const type = (text: string) => {
    const next = resolvePastedPath(path, text);
    go(next);
    if (hasTrailingPathSeparator(next)) return;
    if (getBrowseDirectoryPath(next) !== directory || query.data === null) {
      if (anyFolder && next.trim() !== "")
        onChange({ path: next, name: inferProjectTitleFromPath(next) });
      return;
    }
    const match = filterFilesystemBrowseEntries(entries, getBrowseLeafPathSegment(next)).exactEntry;
    if (match) onChange({ path: match.fullPath, name: match.name });
  };

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <legend className="sr-only">{gt`Folder`}</legend>
      {recent.length === 0 ? null : (
        <ul aria-label={gt`Recent folders`}>
          {recent.map((folder) => (
            <li key={folder.path}>
              <button type="button" className={row} onClick={() => onOpen(folder)}>
                <FolderOpenIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="shrink-0">{folder.name}</span>
                <span className="min-w-0 truncate text-xs text-muted-foreground" dir="ltr">
                  {folder.path}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input
          aria-label={gt`Folder path`}
          value={path}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => type(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            const match = exactEntry ?? (typed === "" ? undefined : visibleEntries[0]);
            if (match === undefined || match === null) return;
            event.preventDefault();
            go(appendBrowsePathSegment(directory, match.name));
          }}
        />
        {onPickNative === null ? null : (
          <Button variant="outline" onClick={onPickNative}>
            <T>Browse</T>
          </Button>
        )}
      </div>
      <div className="max-h-56 overflow-y-auto" aria-label={gt`Folders`} role="group">
        {parent === null || directory === HOME ? null : (
          <button type="button" className={row} aria-label={gt`Up`} onClick={() => go(parent)}>
            <CornerLeftUpIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            ..
          </button>
        )}
        {visibleEntries.map((entry) => (
          <button
            key={entry.fullPath}
            type="button"
            className={row}
            onClick={() => go(appendBrowsePathSegment(directory, entry.name))}
          >
            <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{entry.name}</span>
          </button>
        ))}
        {query.error !== null || access.error !== null ? (
          <p role="alert" className="px-2 py-1.5 text-sm text-muted-foreground">
            {access.error ?? gt`This folder cannot be opened.`}
          </p>
        ) : null}
        {query.data !== null && visibleEntries.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">
            {typed === "" ? <T>No folders in here</T> : <T>No folder with this name</T>}
          </p>
        ) : null}
      </div>
      {onClone === null ? null : (
        <Button variant="ghost" size="sm" onClick={onClone}>
          <GitBranchIcon className="size-4" />
          <T>Copy a project from a web address</T>
        </Button>
      )}
    </fieldset>
  );
}
