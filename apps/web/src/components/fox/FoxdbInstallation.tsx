import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DisconnectedFolder } from "@t3tools/contracts/filesystem";
import type { FoxdbSelection } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { foxdbStatus, projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { AgentInstallTerminal } from "../AgentInstallTerminal";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { installCommand } from "./installCommand";

const useFoxdbSelection = (environmentId: EnvironmentId) => {
  const atom = foxdbStatus({ environmentId, input: {} });
  const status = AsyncResult.getOrElse(useAtomValue(atom), () => null);
  return { status, selection: status?.selection ?? null, refresh: useAtomRefresh(atom) };
};

export function useFoxdbStore(environmentId: EnvironmentId) {
  const { status, selection } = useFoxdbSelection(environmentId);
  if (status === null || selection?.source === "none" || (!status.fox && selection === null)) {
    return null;
  }
  return { store: selection?.store ?? "shared", storePath: status.storePath } as const;
}

export function FoxdbStoreLine({
  store,
  path,
}: {
  readonly store: FoxdbSelection["store"];
  readonly path: string | undefined;
}) {
  const gt = useGT();
  const label =
    store === "separate"
      ? gt`Fox keeps its own memory`
      : gt`Shared with the FoxDB on this computer`;
  return (
    <p className="px-3 py-2.5 text-sm text-muted-foreground sm:px-4">
      {path === undefined ? (
        label
      ) : (
        <Tooltip>
          <TooltipTrigger render={<span />}>{label}</TooltipTrigger>
          <TooltipPopup variant="path">{path}</TooltipPopup>
        </Tooltip>
      )}
    </p>
  );
}

/** The host's foxdb folder while its drive is away, and a way to look again. */
export const useMissingFoxdbFolder = (environmentId: EnvironmentId) => {
  const { selection, refresh } = useFoxdbSelection(environmentId);
  return { missing: selection?.missingFolder ?? null, refresh };
};

/** How to get foxdb on a host: from the app that brings it, or with a command elsewhere. */
export function FoxdbInstallHelp({
  environmentId,
  onCheck,
  unavailable,
}: {
  readonly environmentId: EnvironmentId;
  readonly onCheck?: (() => void) | undefined;
  readonly unavailable?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { status, selection, refresh } = useFoxdbSelection(environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canRun = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canRepair = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const repair = useAtomCommand(projectEnvironment.foxdbUpdate, { reportFailure: false });
  const [installing, setInstalling] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const check = () => {
    refresh();
    onCheck?.();
  };
  const repairBundle = async () => {
    setRepairing(true);
    setRepairError(null);
    try {
      const result = await repair({ environmentId, input: {} });
      if (result._tag === "Success") check();
      else if (!isAtomCommandInterrupted(result)) {
        setRepairError(thrownErrorMessage(squashAtomCommandFailure(result), m));
      }
    } catch (error) {
      setRepairError(thrownErrorMessage(error, m) ?? gt`An error occurred.`);
    }
    setRepairing(false);
  };
  if (status === null) {
    return unavailable === undefined ? null : (
      <>
        <p>{unavailable}</p>
        <Button size="sm" variant="outline" onClick={check}>
          {gt`Check again`}
        </Button>
      </>
    );
  }
  return (
    <>
      <FoxdbInstallText
        bundled={selection !== null}
        onInstall={canRun && config !== null && !installing ? () => setInstalling(true) : null}
        onCheck={check}
        onRepair={selection?.repairable && canRepair ? () => void repairBundle() : undefined}
        repairing={repairing}
      />
      {repairError !== null ? (
        <p role="alert">
          {gt`Could not repair FoxDB.`} {repairError}
        </p>
      ) : null}
      {installing && config !== null ? (
        <div className="w-full">
          <AgentInstallTerminal
            session={{
              environmentId,
              agent: "FoxDB",
              cwd: config.cwd,
              command: installCommand,
              runAtOnce: true,
              keybindings: config.keybindings,
            }}
            onCommandFinished={check}
            onClose={() => {
              setInstalling(false);
              check();
            }}
          />
        </div>
      ) : null}
    </>
  );
}

const MISSING_FOLDER_CHECK_MS = 5_000;

/** Says that foxdb is off because its drive is away. It looks again by itself while it shows. */
export function FoxdbMissingFolder({
  missing,
  onCheck,
}: {
  readonly missing: DisconnectedFolder;
  readonly onCheck: () => void;
}) {
  const gt = useGT();
  const check = useEffectEvent(onCheck);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a timer that asks the host about its drive while this notice shows
  useEffect(() => {
    const interval = window.setInterval(() => check(), MISSING_FOLDER_CHECK_MS);
    return () => window.clearInterval(interval);
  }, []);
  return (
    <div role="status" className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
      <p>
        {missing.drive === null
          ? gt`FoxDB is off because Fox cannot reach its folder. If the folder is on an external drive, connect the drive. FoxDB then turns on by itself.`
          : gt`FoxDB is off because the drive “${{ drive: missing.drive }}” is not connected. Connect it, and FoxDB turns on by itself.`}
      </p>
      <code className="break-all text-xs">{missing.folder}</code>
      <Button size="sm" variant="outline" onClick={onCheck}>
        {gt`Check again`}
      </Button>
    </div>
  );
}

export function FoxdbInstallText({
  bundled,
  onInstall,
  onCheck,
  onRepair,
  repairing = false,
}: {
  readonly bundled: boolean;
  /** Null where this device may not run commands on that computer. */
  readonly onInstall: (() => void) | null;
  readonly onCheck: () => void;
  readonly onRepair?: (() => void) | undefined;
  readonly repairing?: boolean;
}) {
  const gt = useGT();
  return (
    <>
      <p>
        {bundled
          ? gt`Fox could not start the FoxDB that comes with it.`
          : gt`FoxDB lets agents find code at once and remember what you tell them.`}
      </p>
      {bundled || onInstall !== null ? null : (
        <pre className="w-full whitespace-pre-wrap rounded-md border bg-muted/40 p-2 text-xs wrap-anywhere">
          <code>{installCommand}</code>
        </pre>
      )}
      <div className="flex gap-2">
        {bundled || onInstall === null ? null : (
          <Button size="sm" onClick={onInstall}>
            {gt`Install FoxDB`}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onRepair ?? onCheck} disabled={repairing}>
          {repairing ? gt`Repairing…` : onRepair ? gt`Repair` : gt`Check again`}
        </Button>
      </div>
    </>
  );
}

/** Says when the installed foxdb is older than, or another build of, the one Fox brings. */
export function FoxdbUpdateNotice({
  environmentId,
  className,
  offerTerminal = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly className?: string;
  readonly offerTerminal?: boolean;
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
      offerTerminal={offerTerminal}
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

type FoxdbUpdateOutcome = { readonly backup?: string } | { readonly error: string | null };

export function FoxdbUpdateCard({
  selection,
  canUpdate,
  onUpdate,
  className,
  offerTerminal = false,
}: {
  readonly selection: FoxdbSelection | null;
  readonly canUpdate: boolean;
  /** Null when the update was interrupted. */
  readonly onUpdate: () => Promise<FoxdbUpdateOutcome | null>;
  readonly className?: string | undefined;
  /** Offers the fox command for a terminal where only Fox itself has it. */
  readonly offerTerminal?: boolean;
}) {
  const gt = useGT();
  const [updating, setUpdating] = useState(false);
  const [outcome, setOutcome] = useState<FoxdbUpdateOutcome | null>(null);
  const [installed, setInstalled] = useState(false);
  const run = async () => {
    setUpdating(true);
    setOutcome(null);
    setInstalled(forTerminal);
    setOutcome(await onUpdate());
    setUpdating(false);
  };

  const outdated = selection?.outdated ?? null;
  const forTerminal =
    offerTerminal && selection?.source === "bundled" && !selection.repairable && outdated === null;
  if (outcome !== null && !("error" in outcome) && outcome.backup !== undefined) {
    return installed ? (
      <p role="status" className={className}>
        {gt`Installed. Run ${{ command: "~/.foxdb/bin/fox" }} in a terminal, or add that folder to your PATH.`}
      </p>
    ) : (
      <p role="status" className={className}>
        {gt`Updated. The old files are in ${{ folder: outcome.backup }}. Agents that already run change over in their next session.`}
      </p>
    );
  }
  const otherBuild = selection?.otherBuild === true;
  if (selection === null || (outdated === null && !otherBuild && !forTerminal)) return null;
  const versions = { bundled: selection.version ?? "", installed: outdated ?? "" };
  return (
    <div className={className}>
      <div className="flex flex-col items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
        <p>
          {forTerminal
            ? gt`fox-db runs inside Fox and needs no install. Install it only to use the fox command in your own terminal or in agents outside Fox.`
            : otherBuild
              ? gt`Fox brings another build of foxdb ${{ bundled: versions.bundled }}. It keeps the installed one, because you may have put that there yourself.`
              : selection.store === "separate"
                ? gt`Fox runs its own foxdb ${{ bundled: versions.bundled }} with a separate store. Your other tools use foxdb ${{ installed: versions.installed }}, and the new version would change the store they share. Their notes and indexes do not show here until you update.`
                : gt`Fox runs its own foxdb ${{ bundled: versions.bundled }}. Your other tools use foxdb ${{ installed: versions.installed }}.`}
        </p>
        {canUpdate ? (
          <Button size="sm" variant="outline" disabled={updating} onClick={() => void run()}>
            {forTerminal
              ? gt`Install the fox command`
              : otherBuild
                ? gt`Use the build from Fox`
                : gt`Update foxdb for your other tools`}
          </Button>
        ) : (
          <p>{gt`This device may not update foxdb on that computer.`}</p>
        )}
        <p>
          {forTerminal
            ? selection.store === "separate"
              ? gt`Notes saved in Fox until now stay in the separate store.`
              : null
            : otherBuild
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
