import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FoxError } from "@t3tools/contracts/fox";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { FoxdbInstallHelp, FoxdbMissingFolder, useMissingFoxdbFolder } from "./FoxdbInstallation";

const isFoxError = Schema.is(FoxError);

export function FoxNotice({ children }: { readonly children: ReactNode }) {
  return (
    <div role="status" className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function TryAgain({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <Button size="sm" variant="outline" onClick={onRetry}>
      <T>Try again</T>
    </Button>
  );
}

function FoxUnindexed({
  environmentId,
  projectId,
  worktreePath,
  onRetry,
  onIndexWorktree,
}: Pick<
  FoxProblemProps,
  "environmentId" | "projectId" | "worktreePath" | "onRetry" | "onIndexWorktree"
>) {
  const gt = useGT();
  const m = useMessages();
  const canIndex = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const indexProject = useAtomCommand(projectEnvironment.foxdbIndex, { reportFailure: false });
  const [indexing, setIndexing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  if (!canIndex) {
    return <p>{gt`Indexing requires terminal access.`}</p>;
  }
  const index = async () => {
    if (worktreePath !== null) {
      return (await onIndexWorktree?.()) == null ? gt`Indexing failed.` : null;
    }
    const result = await indexProject({ environmentId, input: { projectId } });
    if (result._tag !== "Success") {
      return thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Indexing failed.`;
    }
    onRetry();
    return null;
  };
  return (
    <>
      <p>{gt`Not indexed.`}</p>
      {worktreePath !== null && !onIndexWorktree ? null : (
        <Button
          size="sm"
          variant="outline"
          disabled={indexing}
          onClick={() => {
            setFailed(null);
            setIndexing(true);
            void index()
              .then(setFailed, () => setFailed(gt`Indexing failed.`))
              .finally(() => setIndexing(false));
          }}
        >
          {indexing ? <T>Indexing…</T> : <T>Index</T>}
        </Button>
      )}
      {failed !== null ? (
        <p role="alert" className="text-destructive-foreground">
          {failed}
        </p>
      ) : null}
    </>
  );
}

interface FoxProblemProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly reason: FoxError["reason"];
  readonly onRetry: () => void;
  readonly onIndexWorktree?: () => Promise<string | null>;
}

/** Why fox has no answer, and the one thing to do next. */
export function FoxProblem(props: FoxProblemProps) {
  const gt = useGT();
  const { missing, refresh } = useMissingFoxdbFolder(props.environmentId);
  if (missing !== null) return <FoxdbMissingFolder missing={missing} onCheck={refresh} />;
  switch (props.reason) {
    case "missing":
      return (
        <FoxNotice>
          <FoxdbInstallHelp
            environmentId={props.environmentId}
            onCheck={props.onRetry}
            unavailable={gt`FoxDB is not installed on this computer.`}
          />
        </FoxNotice>
      );
    case "too-old":
      return (
        <FoxNotice>
          <p>{gt`The FoxDB on this computer is too old for this.`}</p>
          <FoxdbInstallHelp environmentId={props.environmentId} onCheck={props.onRetry} />
        </FoxNotice>
      );
    case "unindexed":
      return (
        <FoxNotice>
          <FoxUnindexed {...props} />
        </FoxNotice>
      );
    case "no-commit":
      return (
        <FoxNotice>
          <p>{gt`This folder has no commits.`}</p>
        </FoxNotice>
      );
    case "no-git":
      return (
        <FoxNotice>
          <p>{gt`This folder is not a Git repository.`}</p>
        </FoxNotice>
      );
    case "not-found":
      return (
        <FoxNotice>
          <p>{gt`This project or chat is unavailable.`}</p>
        </FoxNotice>
      );
    case "timed-out":
      return (
        <FoxNotice>
          <p>{gt`The check timed out.`}</p>
          <TryAgain onRetry={props.onRetry} />
        </FoxNotice>
      );
    case "failed":
      return (
        <FoxNotice>
          <p>{gt`The check failed.`}</p>
          <TryAgain onRetry={props.onRetry} />
        </FoxNotice>
      );
  }
}

/** A failed query: fox's own reason, or the connection's message. */
export function FoxQueryProblem({
  failure,
  error,
  ...props
}: Omit<FoxProblemProps, "reason"> & {
  readonly failure: unknown;
  readonly error: string | null;
}) {
  return isFoxError(failure) ? (
    <FoxProblem {...props} reason={failure.reason} />
  ) : (
    <FoxNotice>
      <p>{error}</p>
      <TryAgain onRetry={props.onRetry} />
    </FoxNotice>
  );
}
