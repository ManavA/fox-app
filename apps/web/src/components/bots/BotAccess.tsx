import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotList } from "@t3tools/contracts/bots";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppAsker } from "../commander/AppAsker";
import { Button } from "../ui/button";

/** Says why this app may only look, and lets the person settle it. */
export function BotAccess({
  environmentId,
  list,
}: {
  readonly environmentId: EnvironmentId;
  readonly list: BotList;
}) {
  const gt = useGT();
  const m = useMessages();
  const access = useAtomCommand(orchestrationEnvironment.plan.access, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async () => {
    setBusy(true);
    setError(null);
    const result = await access({ environmentId, input: { action: "ask" } });
    setBusy(false);
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
  };
  return (
    <>
      {list.askers?.map((asker) => (
        <AppAsker key={asker.sessionId} environmentId={environmentId} asker={asker} />
      ))}
      {list.mayDecide ? null : (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <p className="min-w-0 flex-1 basis-56">
            {list.ask === "sent"
              ? gt`Open Fox on the computer itself and allow this app to change Bots.`
              : list.ask === "possible"
                ? gt`This app may look at Bots. To change them or write to them, ask once.`
                : gt`Only Fox on the computer itself can change Bots or write to them.`}
          </p>
          {list.ask === "possible" ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void ask()}>
              <T context="verb, asks the computer for permission">Ask</T>
            </Button>
          ) : null}
          <BotProblem error={error} />
        </div>
      )}
    </>
  );
}

export const BotProblem = ({ error }: { readonly error: string | null }) =>
  error === null ? null : (
    <p role="alert" className="basis-full text-sm text-destructive-foreground wrap-anywhere">
      {error}
    </p>
  );
