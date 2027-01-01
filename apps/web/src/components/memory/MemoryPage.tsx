import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MEMORY_NOTE_MAX_CHARS,
  type MemoryChangeInput,
  type MemoryListResult,
  type MemoryNote,
} from "@t3tools/contracts/memory";
import { foldSearchText } from "@t3tools/shared/path";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArchiveRestoreIcon, PencilIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useCurrentProjectRef } from "../../hooks/useCurrentProjectRef";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  foxdbIsMissing,
  memoryChange,
  memoryList,
  memoryProblem,
  useMemoryOffered,
} from "../../state/memory";
import { type EnvironmentQueryView, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppPageWindow } from "../AppPageWindow";
import { FoxdbInstallHelp } from "../fox/FoxdbInstallation";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { toastManager, stackedThreadToast } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { askToRemember, useRememberRequest } from "./rememberStore";

type Place = "here" | "everywhere" | "archive";

export function MemoryPage() {
  const gt = useGT();
  const primary = usePrimaryEnvironmentId();
  const current = useCurrentProjectRef();
  const environmentId = current?.environmentId ?? primary;
  const offered = useMemoryOffered(environmentId);
  const list = useEnvironmentQuery(
    environmentId !== null && offered ? memoryList({ environmentId, input: {} }) : null,
  );
  const projects = useProjects();
  const target =
    current ??
    projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => ({ environmentId: project.environmentId, projectId: project.id }))[0];
  return (
    <AppPageWindow
      windowId="memory"
      title={gt`Memory`}
      actions={
        list.data !== null && target ? (
          <Button
            data-tour="new-note"
            size="sm"
            variant="outline"
            onClick={() => askToRemember(target, "")}
          >
            <PlusIcon />
            <T>New note</T>
          </Button>
        ) : null
      }
    >
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div data-tour="notes" className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4 sm:p-6">
          {environmentId !== null && offered ? (
            <Notes
              environmentId={environmentId}
              list={list}
              currentProjectId={current?.projectId ?? null}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              <T>This computer does not let you see its memory.</T>
            </p>
          )}
        </div>
      </div>
    </AppPageWindow>
  );
}

function Notes({
  environmentId,
  list,
  currentProjectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly list: EnvironmentQueryView<MemoryListResult>;
  readonly currentProjectId: MemoryNote["projectId"];
}) {
  const gt = useGT();
  const m = useMessages();
  const change = useAtomCommand(memoryChange, { reportFailure: false });
  const [search, setSearch] = useState("");
  const [place, setPlace] = useState<Place>("everywhere");
  const remembering = useRememberRequest((state) => state.request !== null);
  const [wasRemembering, setWasRemembering] = useState(remembering);
  if (wasRemembering !== remembering) {
    setWasRemembering(remembering);
    if (!remembering) list.refresh();
  }
  const run = async (input: MemoryChangeInput) => {
    const result = await change({ environmentId, input });
    list.refresh();
    if (result._tag === "Success") return true;
    toastManager.add({
      type: "error",
      title: m(memoryProblem(squashAtomCommandFailure(result))),
    });
    return false;
  };
  const remove = async ({ handle }: MemoryNote) => {
    if (!(await run({ _tag: "delete", handle }))) return;
    const toast = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Note deleted`,
        timeout: 7_000,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toast);
            void run({ _tag: "undelete", handle });
          },
        },
      }),
    );
  };

  if (list.data === null) {
    if (!list.error) {
      return (
        <p role="status" className="text-sm text-muted-foreground">
          <T>Loading…</T>
        </p>
      );
    }
    return (
      <div role="status" className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
        <p>{m(memoryProblem(list.failure))}</p>
        {foxdbIsMissing(list.failure) ? (
          <FoxdbInstallHelp environmentId={environmentId} onCheck={list.refresh} />
        ) : (
          <Button size="sm" variant="outline" onClick={list.refresh}>
            <T>Check again</T>
          </Button>
        )}
      </div>
    );
  }
  const query = foldSearchText(search.trim());
  const { notes } = list.data;
  const hasPlaces =
    place !== "everywhere" ||
    (notes.length > 0 && (currentProjectId !== null || notes.some((note) => note.archived)));
  const shown = notes.filter(
    (note) =>
      note.archived === (place === "archive") &&
      (place !== "here" || note.projectId === currentProjectId || note.projectId === null) &&
      foldSearchText(note.text).includes(query),
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup variant="plain" className="min-w-48 flex-1">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={gt`Search memory`}
            placeholder={gt`Search memory`}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </InputGroup>
        {hasPlaces ? (
          <ToggleGroup
            variant="segmented"
            size="segmented"
            aria-label={gt`Which notes`}
            value={[place]}
            onValueChange={([value]) => {
              if (value) setPlace(value as Place);
            }}
          >
            <Toggle variant="segmented" size="segmented" value="everywhere">
              <T>All notes</T>
            </Toggle>
            {currentProjectId === null ? null : (
              <Toggle variant="segmented" size="segmented" value="here">
                <T>This project</T>
              </Toggle>
            )}
            {notes.some((note) => note.archived) ? (
              <Toggle variant="segmented" size="segmented" value="archive">
                <T>Archive</T>
              </Toggle>
            ) : null}
          </ToggleGroup>
        ) : null}
      </div>
      {shown.length === 0 ? (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          {notes.length === 0 ? <T>Nothing saved yet.</T> : <T>No note found.</T>}
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {shown.map((note) => (
            <NoteRow
              key={note.handle}
              environmentId={environmentId}
              note={note}
              onEdit={(text) => run({ _tag: "edit", handle: note.handle, text })}
              onDelete={() => void remove(note)}
              onRestore={() => void run({ _tag: "restore", handle: note.handle })}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function NoteRow({
  environmentId,
  note,
  onEdit,
  onDelete,
  onRestore,
}: {
  readonly environmentId: EnvironmentId;
  readonly note: MemoryNote;
  readonly onEdit: (text: string) => Promise<boolean>;
  readonly onDelete: () => void;
  readonly onRestore: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const project = useProjects().find(
    (project) => project.environmentId === environmentId && project.id === note.projectId,
  );
  if (draft !== null) {
    return (
      <li className="py-3">
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void onEdit(draft.trim()).then((saved) => (saved ? setDraft(null) : undefined));
          }}
        >
          <Textarea
            autoFocus
            aria-label={gt`Note`}
            rows={3}
            maxLength={MEMORY_NOTE_MAX_CHARS}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.stopPropagation();
              setDraft(null);
            }}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="sm" disabled={draft.trim() === ""}>
              <T>Save</T>
            </Button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li className="flex items-start gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm wrap-anywhere">{note.text}</p>
        <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span>{note.projectId === null ? gt`All projects` : project?.title}</span>
          {note.savedAt ? <time dateTime={note.savedAt}>{note.savedAt.slice(0, 10)}</time> : null}
          {note.byPerson ? null : <span>{gt`Saved by an agent`}</span>}
          {note.chats.length > 0 ? (
            <span>
              {gt`Used in`}{" "}
              {note.chats.map((chat, index) => (
                <span key={chat.threadId}>
                  {index > 0 ? ", " : null}
                  <Link
                    to="/$environmentId/$threadId"
                    params={{ environmentId, threadId: chat.threadId }}
                    className="underline-offset-2 hover:underline"
                  >
                    {chat.title}
                  </Link>
                </span>
              ))}
            </span>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0">
        {note.archived ? (
          <NoteAction label={gt`Take back from the archive`} onClick={onRestore}>
            <ArchiveRestoreIcon />
          </NoteAction>
        ) : (
          <NoteAction label={gt`Edit note`} onClick={() => setDraft(note.text)}>
            <PencilIcon />
          </NoteAction>
        )}
        <NoteAction label={gt`Delete note`} onClick={onDelete}>
          <Trash2Icon />
        </NoteAction>
      </div>
    </li>
  );
}

function NoteAction({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={<Button size="icon-sm" variant="ghost-muted" aria-label={label} onClick={onClick} />}
      label={label}
    >
      {children}
    </SharedTooltipTrigger>
  );
}
