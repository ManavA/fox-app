import type { SavedSkillSaveResult } from "@t3tools/contracts/savedSkills";
import type {
  TaskRun,
  TaughtTask,
  TaughtTasksAnswerInput,
  TaughtTasksRunInput,
  TaughtTasksSaveInput,
  TaughtTasksState,
} from "@t3tools/contracts/taughtTasks";
import { useGT } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import type { TaughtTaskView } from "../../state/taughtTasks";
import { Dialog, DialogPopup } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { editOf, type TaskEdit, TaskEditor } from "./TaskEditor";
import { RecordingLine, RunLine } from "./TaskLines";
import { TaskRunPanel, TaskValues } from "./TaskRunPanel";

/** A message when it did not work. */
type Answered<A> = Promise<{ readonly value: A } | { readonly problem: string }>;

export interface TaughtTaskCommands {
  readonly record: (action: "pause" | "resume" | "stop" | "discard") => Answered<void>;
  readonly save: (input: TaughtTasksSaveInput) => Answered<SavedSkillSaveResult>;
  readonly run: (input: TaughtTasksRunInput) => Answered<TaskRun>;
  readonly answer: (input: TaughtTasksAnswerInput) => Answered<void>;
}

/** The person must read or choose something. */
const WINDOW: ReadonlySet<TaskRun["status"]> = new Set(["asks", "find", "failed"]);
const OVER: ReadonlySet<TaskRun["status"]> = new Set(["done", "failed", "stopped"]);

/** The whole way: a line while a task is recorded or runs, a window where the person decides. */
export function TaughtTaskDialog({
  state,
  view,
  canUse,
  commands,
  onClose,
}: {
  readonly state: TaughtTasksState;
  readonly view: Pick<TaughtTaskView, "open" | "task"> | null;
  readonly canUse: boolean;
  readonly commands: TaughtTaskCommands;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { recording, draft, run } = state;
  const [followed, setFollowed] = useState<string | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const [changes, setChanges] = useState<
    (Omit<TaskEdit, "task"> & { readonly task: TaughtTask | null }) | null
  >(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const saved = view?.task ?? null;
  const base = draft ?? (view?.open === "edit" ? (saved?.task ?? null) : null);
  // Elsewhere a new recording belongs to the app on the computer where it was made.
  const canEdit = base !== null && (state.canRecord || view !== null);
  const edit =
    base === null ? null : { ...editOf(base, saved), ...changes, task: changes?.task ?? base };
  const needsPerson = run?.status === "asks" || run?.status === "find" || run?.status === "next";

  const shown =
    run !== null && (run.id === followed || needsPerson)
      ? `run:${run.id}:${needsPerson ? `${run.status}:${run.done}` : ""}`
      : view?.open === "run"
        ? "values"
        : canEdit
          ? "edit"
          : null;

  const attempt = async <A,>(command: Answered<A>) => {
    setBusy(true);
    setProblem(null);
    const answer = await command;
    setBusy(false);
    if ("value" in answer) return answer;
    setProblem(answer.problem);
    return undefined;
  };

  const start = async (input: TaughtTasksRunInput) => {
    const started = await attempt(commands.run(input));
    if (started === undefined) return;
    setFollowed(started.value.id);
    // The server keeps the edited steps now and adds what the run learns.
    if (changes !== null) setChanges({ ...changes, task: null });
  };

  const leave = () => {
    setChanges(null);
    setProblem(null);
    onClose();
  };

  const discard = async () => {
    if (saved === null || (changes?.past.length ?? 0) > 0) {
      const sure = await requestConfirmDialog(
        saved === null ? gt`Discard this task?` : gt`Discard your changes?`,
      );
      if (sure === false) return;
    }
    if (draft !== null && (await attempt(commands.record("discard"))) === undefined) return;
    leave();
  };

  const close = () => {
    if (shown === "edit") return void discard();
    if (shown !== null) setClosed(shown);
    if (run !== null && OVER.has(run.status)) setFollowed(null);
    if (shown === "values" || view?.open === "run") leave();
  };

  const save = async (named: { readonly name: string; readonly description: string }) => {
    if (edit === null) return;
    const replaces = saved === null ? null : { projectId: saved.projectId, name: saved.name };
    const send = (over: TaughtTasksSaveInput["replaces"]) =>
      attempt(
        commands.save({
          ...named,
          projectId: saved?.projectId ?? null,
          task: edit.task,
          replaces: over,
        }),
      );
    let answer = await send(replaces);
    if (answer?.value._tag === "Exists") {
      const sure = await requestConfirmDialog(gt`Replace the skill ${{ name: named.name }}?`);
      if (sure !== true) return;
      answer = await send({ projectId: null, name: named.name });
    }
    if (answer === undefined) return;
    if (answer.value._tag !== "Saved") {
      setProblem(gt`This name is taken. Choose another one.`);
      return;
    }
    toastManager.add({ type: "success", title: gt`Task saved` });
    leave();
  };

  if (recording !== null)
    return (
      <RecordingLine
        recording={recording}
        problem={problem}
        disabled={busy || !canUse}
        onRecord={(action) => void attempt(commands.record(action))}
      />
    );
  if (shown === null || shown === closed) return null;
  const showsRun = run !== null && shown.startsWith("run:");
  const answerRun = (answer: TaughtTasksAnswerInput["answer"]) => {
    if (run === null) return;
    setFollowed(run.id);
    void attempt(commands.answer({ run: run.id, answer }));
  };
  if (showsRun && !WINDOW.has(run.status))
    return (
      <RunLine
        run={run}
        problem={problem}
        busy={busy}
        canUse={canUse}
        onAnswer={answerRun}
        onClose={close}
      />
    );
  return (
    <Dialog open disablePointerDismissal onOpenChange={(open) => !open && close()}>
      <DialogPopup className={shown === "edit" ? "sm:max-w-2xl" : "sm:max-w-md"}>
        {showsRun ? (
          <TaskRunPanel
            key={shown}
            run={run}
            problem={problem}
            busy={busy}
            canUse={canUse}
            onAnswer={answerRun}
            onClose={close}
          />
        ) : shown === "values" && saved !== null ? (
          <TaskValues
            saved={saved}
            problem={problem}
            busy={busy}
            canUse={canUse}
            onRun={(values) =>
              void start({
                task: { projectId: saved.projectId, name: saved.name },
                values,
                stepwise: false,
              })
            }
          />
        ) : edit !== null ? (
          <TaskEditor
            edit={edit}
            isNew={saved === null}
            problem={problem}
            busy={busy}
            canUse={canUse}
            onEdit={setChanges}
            onDiscard={() => void discard()}
            onTry={() => void start({ task: { draft: edit.task }, values: [], stepwise: true })}
            onSave={(named) => void save(named)}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
