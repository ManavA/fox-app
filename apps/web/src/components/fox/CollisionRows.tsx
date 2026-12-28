import { clashesForThread, otherClashAgent } from "@t3tools/client-runtime/state/orchestration";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import { useAtomValue } from "@effect/atom-react";
import { parseDiffFromFile } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { useDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { UserAlertFilledIcon } from "../Icons";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";

export function CollisionRows({
  environmentId,
  threadId,
  group = false,
  workerThreadIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly group?: boolean;
  readonly workerThreadIds?: ReadonlySet<string>;
}) {
  const { data } = useEnvironmentQuery(
    orchestrationEnvironment.swarm.subscribe({
      environmentId,
      input: group ? { threadId } : { clashesOnly: true },
    }),
  );
  const current =
    workerThreadIds === undefined
      ? clashesForThread(data, threadId, group)
      : (data?.clashes ?? []).filter(
          ({ left, right }) =>
            left.threadIds.some((id) => workerThreadIds.has(id)) ||
            right.threadIds.some((id) => workerThreadIds.has(id)),
        );
  return (
    <>
      {data?.clashScanPendingThreadIds?.includes(threadId) ? (
        <p className="px-2 text-xs text-muted-foreground">
          <T>Clash scan incomplete</T>
        </p>
      ) : null}
      {current.map((clash) => (
        <CollisionRow
          key={clash.id}
          environmentId={environmentId}
          threadId={threadId}
          clash={clash}
        />
      ))}
    </>
  );
}

export function CollisionRow({
  environmentId,
  threadId,
  clash,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly clash: CollisionClash;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [telling, setTelling] = useState(false);
  const [told, setTold] = useState(false);
  const theme = useDiffThemeName(useRenderedAppearance());
  const tell = useAtomCommand(orchestrationEnvironment.swarm.tellClash);
  const canTell = useAtomValue(
    orchestrationEnvironment.swarm.tellClash.permissionAtom(environmentId),
  );
  const agent = otherClashAgent(clash, threadId);
  const label = gt`Clashes with ${{ agent }}: ${{ symbol: clash.symbol }}`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant="ghost-warning" size="micro" className="max-w-full justify-start" />
        }
      >
        <UserAlertFilledIcon aria-hidden data-testid="clash-needs-you" />
        <span className="truncate">{label}</span>
      </DialogTrigger>
      <DialogPopup className="sm:max-w-5xl">
        <DialogTitle>{label}</DialogTitle>
        {open ? (
          <div className="grid max-h-[60vh] overflow-auto sm:grid-cols-2">
            {[clash.left, clash.right].map((side) => (
              <section key={side.threadIds[0]} className="min-w-0 border p-2">
                <h3 className="mb-2 truncate text-sm">{side.title}</h3>
                <FileDiff
                  fileDiff={parseDiffFromFile(
                    { name: side.path, contents: side.before },
                    { name: side.path, contents: side.after },
                  )}
                  options={{
                    diffStyle: "unified",
                    theme,
                    overflow: "wrap",
                    preferredHighlighter: PREFERRED_HIGHLIGHTER,
                  }}
                />
              </section>
            ))}
          </div>
        ) : null}
        <Button
          disabled={!canTell || telling || told}
          onClick={async () => {
            setTelling(true);
            const work = async () => {
              const result = await tell({ environmentId, input: { id: clash.id } });
              if (result._tag === "Success") setTold(true);
            };
            await work().finally(() => setTelling(false));
          }}
        >
          {told ? gt`Told both` : gt`Tell both`}
        </Button>
      </DialogPopup>
    </Dialog>
  );
}
