import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FoxError } from "@t3tools/contracts/fox";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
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
  const canIndex = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const indexProject = useAtomCommand(projectEnvironment.foxdbIndex, { reportFailure: false });
  const [indexing, setIndexing] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!canIndex) {
    return <p>{gt`Indexing requires terminal access.`}</p>;
  }
  const index = async () => {
    if (worktreePath !== null) return (await onIndexWorktree?.()) != null;
    const result = await indexProject({ environmentId, input: { projectId } });
    if (result._tag !== "Success") return false;
    onRetry();
    return true;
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
            setFailed(false);
            setIndexing(true);
            void index()
              .then(
                (ok) => setFailed(!ok),
                () => setFailed(true),
              )
              .finally(() => setIndexing(false));
          }}
        >
          {indexing ? <T>Indexing…</T> : <T>Index</T>}
        </Button>
      )}
      {failed ? (
        <p role="alert" className="text-destructive-foreground">
          <T>Indexing failed.</T>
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
          <p>{gt`foxdb is not installed on this project's host.`}</p>
          <FoxdbInstallHelp environmentId={props.environmentId} />
        </FoxNotice>
      );
    case "too-old":
      return (
        <FoxNotice>
          <p>{gt`foxdb on this project's host is too old for this view.`}</p>
          <FoxdbInstallHelp environmentId={props.environmentId} />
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
          <p>{gt`This checkout has no commits.`}</p>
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
          <p>{gt`This project or thread is unavailable.`}</p>
        </FoxNotice>
      );
    case "timed-out":
      return (
        <FoxNotice>
          <p>{gt`The check timed out.`}</p>
        </FoxNotice>
      );
    case "failed":
      return (
        <FoxNotice>
          <p>{gt`The check failed.`}</p>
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
      <Button size="sm" variant="outline" onClick={props.onRetry}>
        <T>Try again</T>
      </Button>
    </FoxNotice>
  );
}
