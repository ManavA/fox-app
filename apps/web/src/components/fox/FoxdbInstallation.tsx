import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FoxdbSelection } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { foxdbStatus, projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { installCommand } from "./installCommand";

const useFoxdbSelection = (environmentId: EnvironmentId) => {
  const atom = foxdbStatus({ environmentId, input: {} });
  const status = AsyncResult.getOrElse(useAtomValue(atom), () => null);
  return { selection: status?.selection ?? null, refresh: useAtomRefresh(atom) };
};

/** How to get foxdb on a host: from the app that brings it, or with a command elsewhere. */
export function FoxdbInstallHelp({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return <FoxdbInstallText bundled={useFoxdbSelection(environmentId).selection !== null} />;
}

export function FoxdbInstallText({ bundled }: { readonly bundled: boolean }) {
  const gt = useGT();
  if (bundled) {
    return (
      <p>{gt`Fox brings foxdb with it but could not set it up. Restart Fox on that computer. If this message stays, read the server log there.`}</p>
    );
  }
  return (
    <>
      <p>{gt`Run this command on the computer that hosts your project, then check again.`}</p>
      <pre className="w-full whitespace-pre-wrap rounded-md border bg-muted/40 p-2 text-xs wrap-anywhere">
        <code>{installCommand}</code>
      </pre>
    </>
  );
}

/** Says when the installed foxdb is older than, or another build of, the one Fox brings. */
export function FoxdbUpdateNotice({
  environmentId,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly className?: string;
}) {
  const m = useMessages();
  const { selection, refresh } = useFoxdbSelection(environmentId);
  const canUpdate = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const update = useAtomCommand(projectEnvironment.foxdbUpdate, { reportFailure: false });
  return (
    <FoxdbUpdateCard
      selection={selection}
      canUpdate={canUpdate}
      className={className}
      onUpdate={async () => {
        const result = await update({ environmentId, input: {} });
        if (result._tag === "Success") {
          refresh();
          return result.value;
        }
        if (isAtomCommandInterrupted(result)) return null;
        return { error: thrownErrorMessage(squashAtomCommandFailure(result), m) };
      }}
    />
  );
}

type FoxdbUpdateOutcome = { readonly backup: string } | { readonly error: string | null };

export function FoxdbUpdateCard({
  selection,
  canUpdate,
  onUpdate,
  className,
}: {
  readonly selection: FoxdbSelection | null;
  readonly canUpdate: boolean;
  /** Null when the update was interrupted. */
  readonly onUpdate: () => Promise<FoxdbUpdateOutcome | null>;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [updating, setUpdating] = useState(false);
  const [outcome, setOutcome] = useState<FoxdbUpdateOutcome | null>(null);
  const run = async () => {
    setUpdating(true);
    setOutcome(null);
    setOutcome(await onUpdate());
    setUpdating(false);
  };

  const outdated = selection?.outdated ?? null;
  if (outcome !== null && "backup" in outcome) {
    return (
      <p role="status" className={className}>
        {gt`Updated. The old files are in ${{ folder: outcome.backup }}. Agents that already run change over in their next session.`}
      </p>
    );
  }
  const otherBuild = selection?.otherBuild === true;
  if (selection === null || (outdated === null && !otherBuild)) return null;
  const versions = { bundled: selection.version ?? "", installed: outdated ?? "" };
  return (
    <div className={className}>
      <div className="flex flex-col items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
        <p>
          {otherBuild
            ? gt`Fox brings another build of foxdb ${{ bundled: versions.bundled }}. It keeps the installed one, because you may have put that there yourself.`
            : selection.store === "separate"
              ? gt`Fox runs its own foxdb ${{ bundled: versions.bundled }} with a separate store. Your other tools use foxdb ${{ installed: versions.installed }}, and the new version would change the store they share. Their notes and indexes do not show here until you update.`
              : gt`Fox runs its own foxdb ${{ bundled: versions.bundled }}. Your other tools use foxdb ${{ installed: versions.installed }}.`}
        </p>
        {canUpdate ? (
          <Button size="sm" variant="outline" disabled={updating} onClick={() => void run()}>
            {otherBuild ? gt`Use the build from Fox` : gt`Update foxdb for your other tools`}
          </Button>
        ) : (
          <p>{gt`This device may not update foxdb on that computer.`}</p>
        )}
        <p>
          {otherBuild
            ? gt`This keeps a backup of the old program files. The build from Fox may upgrade the store, which cannot be undone.`
            : selection.store === "separate"
              ? gt`This keeps a backup of the old program files. Notes saved in Fox until now stay in the separate store.`
              : gt`This keeps a backup of the old program files.`}
        </p>
        {outcome !== null && "error" in outcome ? (
          <p role="alert" className="text-destructive-foreground">
            {outcome.error ?? gt`Could not update foxdb.`}
          </p>
        ) : null}
      </div>
    </div>
  );
}
