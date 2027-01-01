import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts/worktreeSetup";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";

export function WorktreeCopyFiles({
  environmentId,
  snapshot,
}: {
  environmentId: EnvironmentId;
  snapshot: WorktreeSetupSnapshot;
}) {
  const send = useAtomCommand(vcsEnvironment.copyWorktreeFiles);
  return (
    <CopyFilesQuestion
      snapshot={snapshot}
      onAnswer={async (answer) => {
        const input = { threadId: snapshot.threadId, ...answer };
        return (await send({ environmentId, input }))._tag === "Success";
      }}
    />
  );
}

/** The question after a failed start, and the folders that were too large to copy without one. */
export function CopyFilesQuestion({
  snapshot,
  onAnswer,
}: {
  snapshot: Pick<WorktreeSetupSnapshot, "copyOffer" | "leftOutFiles">;
  onAnswer: (answer: { files: string[]; folders: string[] }) => Promise<boolean>;
}) {
  const gt = useGT();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const offer = answered.has("") ? [] : (snapshot.copyOffer ?? []);
  const large = (snapshot.leftOutFiles ?? []).flatMap(({ path, bytes }) =>
    bytes === null || answered.has(path) ? [] : [{ path, bytes }],
  );
  if (offer.length === 0 && large.length === 0) return null;
  const chosen = offer.filter(({ path }) => !off.has(path)).map(({ path }) => path);
  const answer = async (key: string, files: string[], folders: string[]) => {
    setBusy(true);
    const done = await onAnswer({ files, folders });
    setBusy(false);
    if (done) setAnswered((current) => new Set([...current, key]));
  };
  return (
    <div className="my-1 ml-8 max-w-lg text-sm">
      {offer.length > 0 ? (
        <fieldset disabled={busy}>
          <legend className="py-1">
            <T>Copy these files into new copies</T>
          </legend>
          {offer.map(({ path }) => (
            <label key={path} className="flex min-h-8 items-center gap-2">
              <Checkbox
                checked={!off.has(path)}
                onCheckedChange={(checked) =>
                  setOff((current) => {
                    const next = new Set(current);
                    if (checked) next.delete(path);
                    else next.add(path);
                    return next;
                  })
                }
              />
              <span dir="ltr" className="min-w-0 truncate font-mono text-xs">
                {path}
              </span>
            </label>
          ))}
          <div className="flex gap-2 py-1">
            <Button
              size="xs"
              disabled={busy || chosen.length === 0}
              onClick={() => void answer("", chosen, [])}
            >
              <T>Copy</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => void answer("", [], [])}
            >
              <T>Not now</T>
            </Button>
          </div>
        </fieldset>
      ) : null}
      {large.map(({ path, bytes }) => (
        <div key={path} className="flex min-h-8 items-center gap-2">
          <span dir="ltr" className="min-w-0 truncate font-mono text-xs">
            {path}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {formatBytes(bytes)}
          </span>
          <Button
            size="xs"
            variant="ghost-muted"
            className="ml-auto"
            disabled={busy}
            aria-label={gt`Copy ${{ folder: path }} into this copy`}
            onClick={() => void answer(path, [], [path])}
          >
            <T>Copy</T>
          </Button>
        </div>
      ))}
    </div>
  );
}
