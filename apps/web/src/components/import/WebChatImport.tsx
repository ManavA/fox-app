import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  readWebChatExport,
  type WebChatExport,
  type WebChatSummary,
} from "@t3tools/client-runtime/web-chat-export";
import { WebChatExportError } from "@t3tools/client-runtime/web-chat-export/error";
import { webChatExportErrorText } from "@t3tools/client-runtime/web-chat-export/error-messages";
import {
  earlierImportProjects,
  importWebChats,
  type WebChatImportTotals,
} from "@t3tools/client-runtime/web-chat-export/import";
import { estimateImportBytes, WEB_CHATS_PER_LOOKUP } from "@t3tools/contracts/agentSessions";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, FileArchiveIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { closeImport } from "../../importDialogStore";
import { newThreadModelSelection } from "../../lib/newThreadModelSelection";
import { cn } from "../../lib/utils";
import { webChatsFind, webChatsImport } from "../../state/agentSessions";
import { useProjects } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { ClaudeAI, OpenAI } from "../Icons";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { DialogFooter, DialogPanel } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import {
  commandValue,
  ImportOutcomeText,
  ImportProgressBar,
  ImportSpaceNote,
  isAbortError,
  useImportErrorText,
} from "./importParts";

const CHATGPT_EXPORT_HELP =
  "https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data";
const CLAUDE_EXPORT_HELP = "https://support.claude.com/en/articles/9450526-export-your-claude-data";
const isExportError = Schema.is(WebChatExportError);
const NEW_PROJECT = "new";
const ROWS_PER_PAGE = 200;
// The regional format of the system, like the other times in the app.
const chatDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

interface OpenedExport {
  readonly source: WebChatExport;
  readonly existing: ReadonlyMap<string, ProjectId>;
  readonly freeBytes: number | null;
}

type Step =
  | { readonly type: "choose" }
  | { readonly type: "reading"; readonly chatCount: number }
  | { readonly type: "pick"; readonly opened: OpenedExport }
  | { readonly type: "importing"; readonly totals: WebChatImportTotals | null }
  | {
      readonly type: "done";
      readonly totals: WebChatImportTotals | null;
      readonly stopped: boolean;
      readonly error: string | null;
      readonly opened: OpenedExport;
    };

interface Choice {
  readonly picked: ReadonlySet<string>;
  readonly separateProjects: boolean;
  /** An existing project, or null for a new one with this name. */
  readonly projectId: ProjectId | null;
  readonly newProjectName: string;
}

export function WebChatImport({
  environmentId,
  onBack,
  onBusyChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly onBack: () => void;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const importErrorText = useImportErrorText();
  const findChats = useAtomCommand(webChatsFind, { reportFailure: false });
  const sendChats = useAtomCommand(webChatsImport, { reportFailure: false });
  const createProject = useAtomCommand(projectEnvironment.createNew, { reportFailure: false });
  const [step, setStep] = useState<Step>({ type: "choose" });
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the running import when the dialog unmounts
  useEffect(() => () => controllerRef.current?.abort(), []);

  // An import that failed right after creating a project uses that project when tried again.
  const createdProjectsRef = useRef(new Map<string, ProjectId>());

  const errorText = (cause: unknown) =>
    isExportError(cause)
      ? webChatExportErrorText(cause.code, m)
      : (importErrorText(cause) ?? gt`Something went wrong. Try again.`);
  const begin = () => {
    const controller = new AbortController();
    controllerRef.current = controller;
    return controller.signal;
  };

  const findExisting = async (source: WebChatExport, signal: AbortSignal) => {
    const existing = new Map<string, ProjectId>();
    let freeBytes: number | null = null;
    for (let start = 0; start < source.chats.length; start += WEB_CHATS_PER_LOOKUP) {
      const chats = source.chats.slice(start, start + WEB_CHATS_PER_LOOKUP).map((chat) => ({
        source: chat.source,
        id: chat.key.slice(chat.source.length + 1),
      }));
      const found = commandValue(await findChats({ environmentId, input: { chats } }, { signal }));
      for (const chat of found.chats) existing.set(`${chat.source}:${chat.id}`, chat.projectId);
      freeBytes = found.freeBytes;
    }
    return { existing, freeBytes };
  };

  const open = async (files: ReadonlyArray<File>) => {
    if (files.length === 0) return;
    const signal = begin();
    setError(null);
    setStep({ type: "reading", chatCount: 0 });
    try {
      const source = await readWebChatExport(files, {
        signal,
        onProgress: (chatCount) => setStep({ type: "reading", chatCount }),
      });
      const found = await findExisting(source, signal);
      setStep({ type: "pick", opened: { source, ...found } });
    } catch (cause) {
      if (!isAbortError(cause)) setError(errorText(cause));
      setStep({ type: "choose" });
    }
  };

  const start = async (opened: OpenedExport, choice: Choice) => {
    const signal = begin();
    const earlier = earlierImportProjects(opened.source.chats, opened.existing);
    const names = new Map(opened.source.projects.map(({ key, name }) => [key, name]));
    const unnamed = opened.source.projects.filter(({ name }) => name === null);
    let totals: WebChatImportTotals | null = null;
    let failure: string | null = null;
    onBusyChange(true);
    setStep({ type: "importing", totals });
    const create = async (projectKey: string | null, name: string) => {
      const createdKey = JSON.stringify([projectKey, name]);
      const known = createdProjectsRef.current.get(createdKey);
      if (known !== undefined) return { projectId: known, created: false };
      const { projectId } = commandValue(await createProject({ environmentId, input: { name } }));
      createdProjectsRef.current.set(createdKey, projectId);
      return { projectId, created: true };
    };
    try {
      totals = await importWebChats({
        source: opened.source,
        picked: choice.picked,
        existing: opened.existing,
        separateProjects: choice.separateProjects,
        projectFor: async (projectKey) => {
          const known = projectKey === null ? choice.projectId : earlier.get(projectKey);
          if (known != null) return { projectId: known, created: false };
          if (projectKey === null) return create(null, choice.newProjectName.trim());
          const index = unnamed.findIndex(({ key }) => key === projectKey) + 1;
          return create(
            projectKey,
            names.get(projectKey) ?? gt`ChatGPT project ${{ number: index }}`,
          );
        },
        send: async (projectId, chats, stopSignal) => {
          const modelSelection = newThreadModelSelection(scopeProjectRef(environmentId, projectId));
          return commandValue(
            await sendChats(
              {
                environmentId,
                input: { projectId, chats, ...(modelSelection ? { modelSelection } : {}) },
              },
              stopSignal === undefined ? {} : { signal: stopSignal },
            ),
          );
        },
        onProgress: (progress) => {
          totals = progress;
          setStep({ type: "importing", totals: progress });
        },
        signal,
      });
    } catch (cause) {
      if (!isAbortError(cause)) failure = errorText(cause);
    }
    onBusyChange(false);
    setStep({ type: "done", totals, stopped: signal.aborted, error: failure, opened });
  };

  const importMore = async (opened: OpenedExport) => {
    const signal = begin();
    setStep({ type: "reading", chatCount: opened.source.chats.length });
    try {
      const found = await findExisting(opened.source, signal);
      setStep({ type: "pick", opened: { ...opened, ...found } });
    } catch (cause) {
      if (!isAbortError(cause)) setError(errorText(cause));
      setStep({ type: "choose" });
    }
  };

  const stop = (
    <Button variant="outline" onClick={() => controllerRef.current?.abort()}>
      <T context="button, stops the import">Stop</T>
    </Button>
  );

  switch (step.type) {
    case "choose":
      return <ChooseFile error={error} onBack={onBack} onFiles={(files) => void open(files)} />;
    case "reading":
      return (
        <>
          <DialogPanel>
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner className="size-4" />
              {step.chatCount === 0
                ? gt`Reading the file…`
                : gt`${plural(
                    { count: step.chatCount },
                    {
                      one: part`Reading the file… ${{ count: step.chatCount }} chat found`,
                      other: part`Reading the file… ${{ count: step.chatCount }} chats found`,
                    },
                  )}`}
            </p>
          </DialogPanel>
          <DialogFooter>{stop}</DialogFooter>
        </>
      );
    case "pick":
      return (
        <PickChats
          environmentId={environmentId}
          opened={step.opened}
          onBack={() => setStep({ type: "choose" })}
          onImport={(choice) => void start(step.opened, choice)}
        />
      );
    case "importing": {
      const { totals } = step;
      return (
        <>
          <DialogPanel>
            <p role="status" className="text-sm font-medium tabular-nums">
              {totals === null
                ? gt`Starting…`
                : gt`Chat ${{ done: totals.done }} of ${{ total: totals.total }}`}
            </p>
            <ImportProgressBar
              label={gt`Import progress`}
              value={totals === null ? 0 : totals.done / totals.total}
            />
            <p className="text-xs text-muted-foreground">
              <T>You can stop at any time. Chats already imported stay in Fox.</T>
            </p>
          </DialogPanel>
          <DialogFooter>{stop}</DialogFooter>
        </>
      );
    }
    case "done":
      return (
        <>
          <DialogPanel>
            <ImportOutcomeText
              importedCount={step.totals?.importedCount ?? 0}
              newerCount={step.totals?.newerCount ?? 0}
              updatedCount={step.totals?.updatedCount ?? 0}
              existingCount={step.totals?.existingCount ?? 0}
              skippedCount={step.totals?.skippedCount ?? 0}
              stopped={step.stopped}
            />
            {step.error === null ? null : (
              <Alert variant="error">
                {gt`The import did not finish. ${{ error: step.error }} You can try again; chats already in Fox are not added twice.`}
              </Alert>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => void importMore(step.opened)}>
              <T>Import more</T>
            </Button>
            <Button onClick={closeImport}>
              <T context="button, closes the dialog">Done</T>
            </Button>
          </DialogFooter>
        </>
      );
  }
}

function HelpLink({ href, children }: { readonly href: string; readonly children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1 text-foreground underline underline-offset-2"
    >
      {children}
      <ExternalLinkIcon className="size-3" aria-hidden />
    </a>
  );
}

function ChooseFile({
  error,
  onBack,
  onFiles,
}: {
  readonly error: string | null;
  readonly onBack: () => void;
  readonly onFiles: (files: ReadonlyArray<File>) => void;
}) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDropTarget, setIsDropTarget] = useState(false);
  return (
    <>
      <DialogPanel>
        <ol className="list-decimal space-y-2 ps-5 text-sm text-muted-foreground">
          <li>
            <T>
              On the ChatGPT or Claude website, open Settings and ask for a data export. ChatGPT has
              it under Data controls, Claude under Privacy.
            </T>
            <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              <HelpLink href={CHATGPT_EXPORT_HELP}>{gt`Help for ChatGPT`}</HelpLink>
              <HelpLink href={CLAUDE_EXPORT_HELP}>{gt`Help for Claude`}</HelpLink>
            </span>
          </li>
          <li>
            <T>
              Wait for their email and download the file. It can take a few days, and the link works
              for 24 hours.
            </T>
          </li>
          <li>
            <T>Choose the file here. If you got several, choose them all.</T>
          </li>
        </ol>
        <div
          className={cn(
            "flex flex-col items-center gap-3 rounded-xl border border-dashed px-3 py-6 text-center transition-colors",
            isDropTarget ? "border-ring bg-accent/20" : "border-border/80 bg-muted/20",
          )}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDropTarget(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setIsDropTarget(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setIsDropTarget(false);
            onFiles([...event.dataTransfer.files]);
          }}
        >
          <FileArchiveIcon className="size-6 text-muted-foreground" aria-hidden />
          <p className="text-sm">
            <T>Drop the .zip file here</T>
          </p>
          <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()}>
            <T>Choose file</T>
          </Button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".zip,.json,application/zip,application/json"
            aria-label={gt`Export file from ChatGPT or Claude`}
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              // Lets the person choose the same file again after an error.
              event.target.value = "";
              onFiles(files);
            }}
          />
        </div>
        {error === null ? null : (
          <Alert aria-live="polite" variant="error">
            {error}
          </Alert>
        )}
        <p className="text-xs text-muted-foreground">
          <T>Text is imported. Images, files and voice recordings are left out.</T>
        </p>
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}>
          <T context="button, returns to the previous step">Back</T>
        </Button>
      </DialogFooter>
    </>
  );
}

function ChatRow({
  chat,
  inFox,
  checked,
  onCheckedChange,
}: {
  readonly chat: WebChatSummary;
  readonly inFox: boolean;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const Icon = chat.source === "chatgpt" ? OpenAI : ClaudeAI;
  return (
    <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40">
      <Checkbox checked={checked} onCheckedChange={(value) => onCheckedChange(value === true)} />
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span dir="auto" className="min-w-0 flex-1 truncate text-sm">
        {chat.title}
      </span>
      {inFox ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>In Fox</T>
        </span>
      ) : null}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {chatDate.format(new Date(chat.updatedAt))}
      </span>
    </label>
  );
}

function PickChats({
  environmentId,
  opened: { source, existing, freeBytes },
  onBack,
  onImport,
}: {
  readonly environmentId: EnvironmentId;
  readonly opened: OpenedExport;
  readonly onBack: () => void;
  readonly onImport: (choice: Choice) => void;
}) {
  const gt = useGT();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [query, setQuery] = useState("");
  const [rowLimit, setRowLimit] = useState(ROWS_PER_PAGE);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [separateProjects, setSeparateProjects] = useState(source.projects.length > 0);
  // Chats from a newer export belong next to the ones imported before.
  const [projectId, setProjectId] = useState<ProjectId | null>(
    () => earlierImportProjects(source.chats, existing).get(null) ?? null,
  );
  const sources = new Set(source.chats.map((chat) => chat.source));
  const [newProjectName, setNewProjectName] = useState(() =>
    sources.size > 1 ? gt`Imported chats` : sources.has("chatgpt") ? "ChatGPT" : "Claude",
  );
  const project = projects.find(({ id }) => id === projectId) ?? null;

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = source.chats.filter((chat) => {
    const title = chat.title.toLowerCase();
    return words.every((word) => title.includes(word));
  });
  const allShownPicked = shown.length > 0 && shown.every(({ key }) => picked.has(key));
  const neededBytes = source.chats.reduce(
    (sum, chat) =>
      picked.has(chat.key) && !existing.has(chat.key) ? sum + estimateImportBytes(chat) : sum,
    0,
  );
  const toggle = (keys: ReadonlyArray<string>, checked: boolean) => {
    const next = new Set(picked);
    for (const key of keys) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    setPicked(next);
  };
  const projectItems = [
    { value: NEW_PROJECT, label: gt`A new project` },
    ...projects.map(({ id, title }) => ({ value: id as string, label: title })),
  ];

  return (
    <>
      <DialogPanel>
        <Input
          type="search"
          value={query}
          placeholder={gt`Search chat titles`}
          aria-label={gt`Search chat titles`}
          onChange={(event) => {
            setQuery(event.target.value);
            setRowLimit(ROWS_PER_PAGE);
          }}
        />
        <fieldset className="min-w-0">
          <legend className="sr-only">
            <T>Chats to import</T>
          </legend>
          <label className="flex cursor-pointer items-center gap-2.5 border-b px-2 pb-2 text-sm font-medium">
            <Checkbox
              checked={allShownPicked}
              indeterminate={!allShownPicked && shown.some(({ key }) => picked.has(key))}
              disabled={shown.length === 0}
              onCheckedChange={(checked) =>
                toggle(
                  shown.map(({ key }) => key),
                  checked === true,
                )
              }
            />
            {gt`${plural(
              { count: shown.length },
              {
                one: part`All (${{ count: shown.length }} chat)`,
                other: part`All (${{ count: shown.length }} chats)`,
              },
            )}`}
          </label>
          <div className="mt-1 max-h-72 overflow-y-auto">
            {shown.slice(0, rowLimit).map((chat) => (
              <ChatRow
                key={chat.key}
                chat={chat}
                inFox={existing.has(chat.key)}
                checked={picked.has(chat.key)}
                onCheckedChange={(checked) => toggle([chat.key], checked)}
              />
            ))}
            {shown.length === 0 ? (
              <p className="px-2 py-3 text-sm text-muted-foreground">
                <T>No chat has this in its title.</T>
              </p>
            ) : null}
            {shown.length > rowLimit ? (
              <Button
                variant="ghost"
                size="sm"
                className="w-full"
                onClick={() => setRowLimit(rowLimit + ROWS_PER_PAGE)}
              >
                <T>Show more</T>
              </Button>
            ) : null}
          </div>
        </fieldset>
        {source.unreadableCount > 0 ? (
          <p role="status" className="text-xs text-muted-foreground">
            {gt`${plural(
              { count: source.unreadableCount },
              {
                one: part`${{ count: source.unreadableCount }} chat in the file could not be read.`,
                other: part`${{ count: source.unreadableCount }} chats in the file could not be read.`,
              },
            )}`}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Label>
            <T>Put them in</T>
          </Label>
          <Select
            value={project?.id ?? NEW_PROJECT}
            onValueChange={(value) =>
              setProjectId(projects.find(({ id }) => id === value)?.id ?? null)
            }
            items={projectItems}
          >
            <SelectTrigger size="sm" aria-label={gt`Project for the chats`}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {projectItems.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {project === null ? (
            <Input
              size="sm"
              className="min-w-32 flex-1"
              value={newProjectName}
              maxLength={100}
              aria-label={gt`Name of the new project`}
              onChange={(event) => setNewProjectName(event.target.value)}
            />
          ) : null}
        </div>
        {source.projects.length > 0 ? (
          <label className="flex cursor-pointer items-start gap-2.5 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={separateProjects}
              onCheckedChange={(checked) => setSeparateProjects(checked === true)}
            />
            <T>Keep chats that were in a ChatGPT or Claude project in a project of their own</T>
          </label>
        ) : null}
        <ImportSpaceNote neededBytes={neededBytes} freeBytes={freeBytes} />
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}>
          <T context="button, returns to the previous step">Back</T>
        </Button>
        <Button
          disabled={picked.size === 0 || (project === null && newProjectName.trim() === "")}
          onClick={() =>
            onImport({ picked, separateProjects, projectId: project?.id ?? null, newProjectName })
          }
        >
          {picked.size === 0
            ? gt({ context: "button, starts the import" })`Import`
            : gt`${plural(
                { count: picked.size },
                {
                  one: part`Import ${{ count: picked.size }} chat`,
                  other: part`Import ${{ count: picked.size }} chats`,
                },
              )}`}
        </Button>
      </DialogFooter>
    </>
  );
}
