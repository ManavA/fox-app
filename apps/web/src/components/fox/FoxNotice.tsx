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
}: Pick<FoxProblemProps, "environmentId" | "projectId" | "worktreePath" | "onRetry">) {
  const gt = useGT();
  const canIndex = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const indexProject = useAtomCommand(projectEnvironment.foxdbIndex, { reportFailure: false });
  const [indexing, setIndexing] = useState(false);
  const [failed, setFailed] = useState(false);

  // The button indexes the project's own folder, which does not cover a worktree.
  if (worktreePath !== null) {
    return (
      <p>
        {gt`This worktree is not indexed. Run ${{ command: "fox index ." }} in its folder, then refresh.`}
      </p>
    );
  }
  if (!canIndex) {
    return (
      <p>
        {gt`This project is not indexed, and this device may not run commands on its host. Run ${{ command: "fox index ." }} there, then refresh.`}
      </p>
    );
  }
  return (
    <>
      <p>{gt`This project is not indexed. Index it to see callers, tests and other work.`}</p>
      <Button
        size="sm"
        variant="outline"
        disabled={indexing}
        onClick={() => {
          setFailed(false);
          setIndexing(true);
          void indexProject({ environmentId, input: { projectId } }).then((result) => {
            setIndexing(false);
            if (result._tag === "Success") onRetry();
            else setFailed(true);
          });
        }}
      >
        {indexing ? <T>Indexing…</T> : <T>Index this project</T>}
      </Button>
      {failed ? (
        <p role="alert" className="text-destructive-foreground">
          <T>Could not index this project. Check FoxDB on the project host and try again.</T>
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
          <p>{gt`This checkout has no commit yet. Fox compares your work with the last commit, so make a first commit, then refresh.`}</p>
        </FoxNotice>
      );
    case "no-git":
      return (
        <FoxNotice>
          <p>{gt`This folder is not a Git repository. Fox compares your work with the last commit, so it needs one. Run ${{ command: "git init" }} there and make a first commit, then refresh. Map, Code and Memory work without Git.`}</p>
        </FoxNotice>
      );
    case "not-found":
      return (
        <FoxNotice>
          <p>{gt`This project or thread is no longer available. Open another one.`}</p>
        </FoxNotice>
      );
    case "timed-out":
      return (
        <FoxNotice>
          <p>{gt`Fox took too long to answer. Wait for indexing to finish, then refresh.`}</p>
        </FoxNotice>
      );
    case "failed":
      return (
        <FoxNotice>
          <p>{gt`Fox could not answer. Refresh, and read the server log if it fails again.`}</p>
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
