import { resumeRebootWork } from "@t3tools/client-runtime/state/resume-thread";
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import type { RebootWorkItem } from "@t3tools/contracts/background";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { part, plural, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { toastManager } from "./ui/toast";

const keyOf = (item: RebootWorkItem) =>
  item.kind === "chat" ? item.runId : `${item.threadId}/${item.terminalId}`;

export function RebootWorkNotice() {
  const environmentId = usePrimaryEnvironmentId();
  const manage = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const chats = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const terminals = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const { data, refresh } = useEnvironmentQuery(
    environmentId !== null && manage
      ? serverEnvironment.rebootWork({ environmentId, input: {} })
      : null,
  );
  const items = data?.filter((item) =>
    item.kind === "chat" ? chats || item.continues === true : terminals,
  );
  return environmentId !== null && items && items.length > 0 ? (
    <RebootWorkCard
      key={environmentId}
      environmentId={environmentId}
      items={items}
      refresh={refresh}
    />
  ) : null;
}

function RebootWorkCard({
  environmentId,
  items: all,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly items: ReadonlyArray<RebootWorkItem>;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const resolve = useAtomCommand(serverEnvironment.resolveRebootWork, { reportFailure: false });
  const [choosing, setChoosing] = useState(false);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const going = all.filter((item) => item.kind === "chat" && item.continues === true);
  const items = all.filter((item) => !going.includes(item));
  const goingCount = going.length;
  const goingText = gt`${plural({ goingCount }, { one: "1 chat goes on by itself after the restart of the computer.", other: part`${{ goingCount }} chats go on by themselves after the restart of the computer.` })}`;
  const chatCount = items.filter((item) => item.kind === "chat").length;
  const terminalCount = items.length - chatCount;
  const selected = items.filter((item) => !unchecked.has(keyOf(item)));
  const run = async (targets: ReadonlyArray<RebootWorkItem>, action: "continue" | "dismiss") => {
    let failed = false;
    for (const item of targets) {
      if (action === "continue") {
        const outcome = await resumeRebootWork(environmentId, item, startTurn, openTerminal);
        if (outcome._tag !== "Success") {
          failed = true;
          continue;
        }
      }
      const input =
        item.kind === "chat"
          ? { kind: item.kind, threadId: item.threadId, runId: item.runId }
          : { kind: item.kind, threadId: item.threadId, terminalId: item.terminalId };
      const acknowledged = await resolve({ environmentId, input });
      failed ||= acknowledged._tag !== "Success" || !acknowledged.value;
    }
    if (failed) {
      toastManager.add({
        type: "error",
        title:
          action === "continue"
            ? gt`Some work could not continue.`
            : gt`Some work could not be dismissed.`,
      });
    } else {
      setChoosing(false);
    }
  };
  const finish = (targets: ReadonlyArray<RebootWorkItem>, action: "continue" | "dismiss") => {
    setBusy(true);
    return run(targets, action).finally(() => {
      refresh();
      setBusy(false);
    });
  };
  const title =
    terminalCount === 0
      ? gt`${plural({ chatCount }, { one: "1 chat was running", other: part`${{ chatCount }} chats were running` })}`
      : chatCount === 0
        ? gt`${plural({ terminalCount }, { one: "1 terminal was running", other: part`${{ terminalCount }} terminals were running` })}`
        : gt`${plural({ chatCount }, { one: "1 chat", other: part`${{ chatCount }} chats` })} and ${plural({ terminalCount }, { one: "1 terminal", other: part`${{ terminalCount }} terminals` })} were running`;

  return (
    <aside className="mx-3 my-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
      <div className="min-w-0 flex-1 text-sm font-medium">
        {items.length > 0 ? <p>{title}</p> : null}
        {goingCount > 0 ? (
          <p className={cn(items.length > 0 && "font-normal text-muted-foreground")}>{goingText}</p>
        ) : null}
      </div>
      {items.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 max-sm:order-1 max-sm:w-full">
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setUnchecked(new Set());
              setChoosing(true);
            }}
          >{gt`Choose`}</Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void finish(items, "continue")}
          >
            {gt`Continue all`}
          </Button>
        </div>
      ) : null}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Dismiss`}
        disabled={busy}
        onClick={() => void finish(all, "dismiss")}
      >
        <XIcon />
      </Button>
      <Dialog
        open={choosing}
        onOpenChange={(open) => {
          if (!busy) setChoosing(open);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`Continue work`}</DialogTitle>
            {terminalCount > 0 ? (
              <DialogDescription>{gt`Terminals open a new shell. Run previous commands from the terminal.`}</DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-3">
              {items.map((item) => {
                const key = keyOf(item);
                return (
                  <label key={key} className="flex items-center gap-3 text-sm">
                    <Checkbox
                      disabled={busy}
                      checked={!unchecked.has(key)}
                      onCheckedChange={(checked) => {
                        setUnchecked((previous) => {
                          const next = new Set(previous);
                          if (checked) next.delete(key);
                          else next.add(key);
                          return next;
                        });
                      }}
                    />
                    <span className="min-w-0">
                      <span dir="auto" className="block truncate">
                        {item.title}
                      </span>
                      {item.kind === "terminal" && item.command !== undefined ? (
                        <code dir="ltr" className="block truncate text-xs text-muted-foreground">
                          {item.command}
                        </code>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {item.kind === "chat" ? gt`Chat` : gt`Terminal`}
                    </span>
                  </label>
                );
              })}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={busy || selected.length === 0}
              onClick={() => void finish(selected, "dismiss")}
            >
              {gt`Dismiss selected`}
            </Button>
            <Button
              disabled={busy || selected.length === 0}
              onClick={() => void finish(selected, "continue")}
            >
              {gt`Continue selected`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </aside>
  );
}
