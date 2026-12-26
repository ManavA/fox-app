import type { FoxReadyResult } from "@t3tools/contracts/fox";
import { msg, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { FoxWorkspace } from "./foxWorkspace";

const STATUS = {
  passed: { label: msg({ context: "result of a check" })`Passed`, variant: "success" },
  failed: { label: msg({ context: "result of a check" })`Failed`, variant: "error" },
  warning: { label: msg({ context: "result of a check" })`Needs a look`, variant: "warning" },
  not_run: { label: msg({ context: "result of a check" })`Not run`, variant: "warning" },
  not_needed: { label: msg({ context: "result of a check" })`Not needed`, variant: "secondary" },
  unknown: { label: msg({ context: "result of a check" })`Not checked`, variant: "warning" },
} as const;

export function FoxSection({
  title,
  status,
  children,
}: {
  readonly title: string;
  readonly status?: FoxReadyResult["callers"]["status"];
  readonly children: ReactNode;
}) {
  const m = useMessages();
  return (
    <section
      aria-label={title}
      className="flex flex-col items-start gap-2 border-t border-border/60 pt-3 text-sm text-muted-foreground"
    >
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium text-foreground">{title}</h3>
        {status === undefined ? null : (
          <Badge size="sm" variant={STATUS[status].variant}>
            {m(STATUS[status].label)}
          </Badge>
        )}
      </div>
      {children}
    </section>
  );
}

/** Puts a prompt into the composer; the user reads and sends it. */
export function FoxAskAgent({
  workspace,
  prompt,
}: {
  readonly workspace: FoxWorkspace;
  readonly prompt: () => string;
}) {
  const gt = useGT();
  const [outcome, setOutcome] = useState<"added" | "refused" | null>(null);
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={() => setOutcome(workspace.onInsertText(prompt()) ? "added" : "refused")}
      >
        {gt`Ask the agent`}
      </Button>
      {outcome === "added" ? (
        <p role="status">{gt`Added to your message. Read it, then send it.`}</p>
      ) : null}
      {outcome === "refused" ? (
        <p role="alert" className="text-warning-foreground">
          {gt`The composer is not ready`}
        </p>
      ) : null}
    </>
  );
}
