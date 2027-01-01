import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { scheduledTaskHistoryLabel } from "@t3tools/client-runtime/scheduled-task-when-asleep";
import { T, useMessages, Var } from "gt-react";
import type { ReactNode } from "react";

import { textDirection } from "~/textDirection";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { ScheduledRelativeLabel } from "./ScheduledRelativeLabel";

const FAILED_KINDS: ReadonlySet<string> = new Set(["start_failed", "check_failed"]);

export function ScheduledTaskHistoryDialog({
  environmentId,
  task,
  onClose,
  renderThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly onClose: () => void;
  readonly renderThread: (threadId: ThreadId) => ReactNode;
}) {
  const messages = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTaskHistory({ environmentId, input: { id: task.id } }),
    messages,
  );
  const entries = query.data?.entries ?? null;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>
              History · <Var>{<bdi dir={textDirection(task.title)}>{task.title}</bdi>}</Var>
            </T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {query.error ? (
            <p className="text-sm text-destructive" role="alert">
              {query.error}
            </p>
          ) : entries === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              <T>Loading history…</T>
            </p>
          ) : entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No runs yet.</T>
            </p>
          ) : (
            <ul className="space-y-1">
              {entries.map((entry) => (
                <li
                  key={entry.id}
                  className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm"
                >
                  <span
                    className={
                      FAILED_KINDS.has(entry.kind)
                        ? "text-destructive"
                        : entry.kind === "started"
                          ? undefined
                          : "text-muted-foreground"
                    }
                  >
                    {scheduledTaskHistoryLabel(entry, messages)}
                    {entry.count > 1 &&
                    (entry.kind === "nothing_to_do" || entry.kind === "check_failed")
                      ? ` ×${entry.count}`
                      : null}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    <ScheduledRelativeLabel value={entry.lastAt} />
                  </span>
                  {entry.threadId === null ? null : renderThread(entry.threadId)}
                  {entry.detail === null ? null : (
                    <span className="min-w-0 basis-full break-words text-xs text-muted-foreground">
                      {entry.detail}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={query.isPending} onClick={query.refresh}>
            <T>Refresh</T>
          </Button>
          <DialogClose render={<Button size="sm" />}>
            <T>Done</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
