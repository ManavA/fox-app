import { useAtomRefresh } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { SavedPrompt, SavedPromptPlace } from "@t3tools/contracts/savedPrompts";
import { fillPromptBlanks, promptBlanks, toPromptName } from "@t3tools/shared/promptBlanks";
import {
  SAVED_PROMPT_PLACES,
  savedPromptProblem,
} from "@t3tools/client-runtime/state/saved-prompt-questions";
import { T, useGT, useMessages } from "gt-react";
import { type FormEvent, useId, useState } from "react";

import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { savedPromptsEnvironment } from "../../state/savedPrompts";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  applyPrompt,
  closePromptDialog,
  openPromptDialog,
  type PromptPlace,
  usePromptDialog,
} from "./promptDialogStore";

export function PromptDialogs() {
  const request = usePromptDialog((state) => state.request);
  if (request === null) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && closePromptDialog()}>
      <DialogPopup className="sm:max-w-lg">
        {request.kind === "save" ? (
          <ConnectedPromptForm place={request.place} editing={null} text={request.text} />
        ) : request.kind === "edit" ? (
          <ConnectedPromptForm
            place={request.place}
            editing={request.prompt}
            text={request.prompt.text}
          />
        ) : request.kind === "fill" ? (
          <FillBlanks
            prompt={request.prompt}
            onCancel={closePromptDialog}
            onFilled={(text) => {
              closePromptDialog();
              request.onFilled(text);
            }}
          />
        ) : (
          <PromptList place={request.place} text={request.text} onUse={request.onUse} />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function usePromptCommands(place: PromptPlace) {
  const { environmentId, projectId } = place;
  const save = useAtomCommand(savedPromptsEnvironment.save, { reportFailure: false });
  const remove = useAtomCommand(savedPromptsEnvironment.remove);
  const refresh = useAtomRefresh(
    savedPromptsEnvironment.list({ environmentId, input: { projectId } }),
  );
  return { save, remove, refresh };
}

function ConnectedPromptForm({
  place,
  editing,
  text,
}: {
  readonly place: PromptPlace;
  readonly editing: SavedPrompt | null;
  readonly text: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, projectId } = place;
  const project = useProject(projectId === null ? null : scopeProjectRef(environmentId, projectId));
  const { save, refresh } = usePromptCommands(place);
  return (
    <PromptForm
      editing={editing}
      text={text}
      projectTitle={project?.title ?? null}
      onCancel={closePromptDialog}
      onSave={async (prompt, replaces) => {
        const result = await save({ environmentId, input: { projectId, prompt, replaces } });
        if (result._tag === "Failure") {
          return { problem: savedPromptProblem(result, m) };
        }
        if (result.value._tag === "Exists") return { existing: result.value.text };
        refresh();
        closePromptDialog();
        toastManager.add({ type: "success", title: gt`Saved as /${{ name: prompt.name }}` });
        return null;
      }}
    />
  );
}

export function PromptForm({
  editing,
  text: initialText,
  projectTitle,
  onSave,
  onCancel,
}: {
  /** The prompt being changed, whose name and place stay. Null for a new one. */
  readonly editing: SavedPrompt | null;
  readonly text: string;
  /** Null without a project: the prompt is then for all projects. */
  readonly projectTitle: string | null;
  readonly onSave: (
    prompt: SavedPrompt,
    replaces: string | null,
  ) => Promise<{ readonly problem: string } | { readonly existing: string } | null>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const [typedName, setTypedName] = useState(editing?.name ?? "");
  const [text, setText] = useState(initialText.trim());
  const [place, setPlace] = useState<SavedPromptPlace>(
    editing?.place ?? (projectTitle === null ? "all" : "project"),
  );
  const [existing, setExisting] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = editing?.name ?? toPromptName(typedName);
  const blanks = promptBlanks(text);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    const outcome = await onSave({ name, text, place }, existing ?? editing?.text ?? null);
    setBusy(false);
    if (outcome === null) return;
    if ("existing" in outcome) setExisting(outcome.existing);
    else setProblem(outcome.problem);
  };

  return (
    <form className="contents" onSubmit={(event) => void submit(event)}>
      <DialogHeader>
        <DialogTitle>{editing === null ? gt`Save as prompt` : `/${name}`}</DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4">
          {editing === null ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-name`}>
                <T>Name</T>
              </Label>
              <Input
                id={`${id}-name`}
                autoFocus
                value={typedName}
                maxLength={64}
                onChange={(event) => {
                  setTypedName(event.target.value);
                  setExisting(null);
                }}
              />
              {name === "" ? null : (
                <p className="text-xs text-muted-foreground" dir="ltr">
                  /{name}
                </p>
              )}
            </div>
          ) : null}
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-text`}>
              <T>Text</T>
            </Label>
            <Textarea
              id={`${id}-text`}
              dir="auto"
              rows={6}
              value={text}
              maxLength={50_000}
              onChange={(event) => setText(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {blanks.length === 0
                ? gt`Write a name in braces, such as {file}, to be asked for it.`
                : gt`Asks for ${{ blanks: blanks.join(", ") }}`}
            </p>
          </div>
          {editing !== null || projectTitle === null ? null : (
            <RadioGroup
              aria-label={gt`Where the prompt is offered`}
              value={place}
              onValueChange={(value) => {
                setPlace(value as SavedPromptPlace);
                setExisting(null);
              }}
            >
              <Label>
                <Radio value="project" />
                {gt`Only in ${{ project: projectTitle }}`}
              </Label>
              <Label>
                <Radio value="all" />
                <T>In all projects</T>
              </Label>
              <Label>
                <Radio value="shared" />
                <T>In the project's files, to share with Git</T>
              </Label>
            </RadioGroup>
          )}
          <div role="status" className="text-sm">
            {existing === null ? null : (
              <div className="flex flex-col gap-2">
                <p>{gt`/${{ name }} is there already with this text:`}</p>
                <p className="max-h-24 overflow-auto rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap">
                  {existing}
                </p>
              </div>
            )}
            {problem === null ? null : <p className="text-destructive">{problem}</p>}
          </div>
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={busy || name === "" || text.trim() === ""}>
          {busy ? gt`Saving…` : existing === null ? gt`Save` : gt`Replace`}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function FillBlanks({
  prompt,
  onFilled,
  onCancel,
}: {
  readonly prompt: SavedPrompt;
  readonly onFilled: (text: string) => void;
  readonly onCancel: () => void;
}) {
  const m = useMessages();
  const id = useId();
  const blanks = promptBlanks(prompt.text);
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({});
  const answerTo = (blank: string) => (Object.hasOwn(answers, blank) ? answers[blank] : "") ?? "";
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        onFilled(fillPromptBlanks(prompt.text, answers));
      }}
    >
      <DialogHeader>
        <DialogTitle dir="ltr">/{prompt.name}</DialogTitle>
        <DialogDescription>{m(SAVED_PROMPT_PLACES[prompt.place])}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4">
          {blanks.map((blank, index) => (
            <div key={blank} className="flex flex-col gap-2">
              <Label htmlFor={`${id}-${index}`}>{blank}</Label>
              <Input
                id={`${id}-${index}`}
                autoFocus={index === 0}
                dir="auto"
                value={answerTo(blank)}
                onChange={(event) =>
                  setAnswers((current) => ({ ...current, [blank]: event.target.value }))
                }
              />
            </div>
          ))}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit">
          <T>Put into the message</T>
        </Button>
      </DialogFooter>
    </form>
  );
}

function PromptList({
  place,
  text,
  onUse,
}: {
  readonly place: PromptPlace;
  readonly text: string;
  readonly onUse: ((text: string) => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, projectId } = place;
  const query = useEnvironmentQuery(
    savedPromptsEnvironment.list({ environmentId, input: { projectId } }),
  );
  const { save, remove, refresh } = usePromptCommands(place);
  const removePrompt = async (prompt: SavedPrompt) => {
    const removed = await remove({
      environmentId,
      input: { projectId, place: prompt.place, name: prompt.name },
    });
    if (removed._tag === "Failure") return;
    refresh();
    const toast = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`/${{ name: prompt.name }} removed`,
        timeout: 7_000,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toast);
            void save({ environmentId, input: { projectId, prompt, replaces: null } }).then(
              refresh,
            );
          },
        },
      }),
    );
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Saved prompts</T>
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        {query.data === null ? (
          <p className="text-sm text-muted-foreground">{query.error ?? gt`Loading…`}</p>
        ) : query.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No saved prompts yet</T>
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {query.data.map((prompt) => (
              <li
                key={`${prompt.place}:${prompt.name}`}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className="flex items-baseline gap-2">
                    <span className="truncate text-sm font-medium" dir="ltr">
                      /{prompt.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {m(SAVED_PROMPT_PLACES[prompt.place])}
                    </span>
                  </p>
                  <p className="line-clamp-2 text-xs text-muted-foreground" dir="auto">
                    {prompt.text}
                  </p>
                </div>
                {onUse === null ? null : (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={gt`Use ${{ name: prompt.name }}`}
                    onClick={() => {
                      closePromptDialog();
                      applyPrompt(prompt, onUse);
                    }}
                  >
                    <T context="puts a saved prompt into the message">Use</T>
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Edit ${{ name: prompt.name }}`}
                  onClick={() => openPromptDialog({ kind: "edit", place, prompt })}
                >
                  <T>Edit</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Remove ${{ name: prompt.name }}`}
                  onClick={() => void removePrompt(prompt)}
                >
                  <T>Remove</T>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={() => openPromptDialog({ kind: "save", place, text })}>
          {text.trim() === "" ? gt`New prompt` : gt`Save this message`}
        </Button>
      </DialogFooter>
    </>
  );
}
