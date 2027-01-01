import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PlanAsker } from "@t3tools/contracts/commander";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

/** An app that wants to decide in the person's place, about plans and Bots alike. */
export function AppAsker({
  environmentId,
  asker: { sessionId, label, address },
}: {
  readonly environmentId: EnvironmentId;
  readonly asker: PlanAsker;
}) {
  const gt = useGT();
  const m = useMessages();
  const access = useAtomCommand(orchestrationEnvironment.plan.access, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (action: "allow" | "refuse") => {
    setBusy(true);
    setError(null);
    const result = await access({ environmentId, input: { action, sessionId } });
    setBusy(false);
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
  };
  const app = address === null ? label : `${label} (${address})`;
  return (
    <section
      aria-label={gt`An app asks for permission`}
      className="mx-auto w-full max-w-(--chat-content-max-width) space-y-2 px-2 pb-4 text-xs text-foreground"
    >
      <p className="wrap-anywhere">
        {gt`${{ app }} asks to decide about plans and Bots. Allow it only if you asked for it there yourself.`}
      </p>
      {error === null ? null : (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer("allow")}>
          <T context="verb, gives an app permission">Allow</T>
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer("refuse")}>
          <T context="verb, refuses an app permission">Refuse</T>
        </Button>
      </div>
    </section>
  );
}
