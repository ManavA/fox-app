import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  databaseReclaimMinutes,
  type DatabaseStorageStatus,
  type SafetyCopies,
} from "@t3tools/contracts/settings";
import { useMessages, msg, part, plural, T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatBytes, formatFixed } from "../../lib/formatBytes";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const formatGiB = (bytes: number) => `${formatFixed(bytes / 1024 ** 3, 1)} GiB`;

/** Offers to reclaim the space on every machine whose database still holds at least 1 GiB of freed pages. */
export function DatabaseStorageNotice({
  environments,
}: {
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const gt = useGT();
  const recommendations = useAtomValue(
    serverEnvironment.databaseCompactionRecommendations(
      JSON.stringify(environments.map((environment) => environment.environmentId)),
    ),
  );
  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "command",
      unavailableMessage: msg("Clipboard API is unavailable while copying command."),
      failureMessage: msg("Failed to copy command to the clipboard."),
    },
  });
  if (recommendations.length === 0) return null;
  return (
    <SettingsSection id="storage-database" title={gt`Database`}>
      <SettingsRow
        title={gt`Reclaim freed database space`}
        description={
          recommendations.every((recommendation) => recommendation.reclaimable)
            ? gt`These databases still hold space freed by history cleanup.`
            : gt`These databases still hold space freed by history cleanup. If a computer shows a command, run it there. It restarts the background service. Quit the desktop app first if it hosts the computer.`
        }
      />
      {recommendations.map(({ environmentId, status, reclaimable }) => {
        const label =
          environments.find((environment) => environment.environmentId === environmentId)?.label ??
          environmentId;
        return reclaimable ? (
          <ReclaimRow
            key={environmentId}
            environmentId={environmentId}
            label={label}
            status={status}
          />
        ) : (
          <SettingsRow
            key={environmentId}
            title={gt`${{ amount: formatGiB(status.reclaimableBytes) }} on ${{ environment: label }}`}
            description={<code className="select-text break-all">{status.compactCommand}</code>}
            control={
              <Button
                variant="outline"
                size="xs"
                onClick={() => copyToClipboard(status.compactCommand, undefined)}
              >
                <T>Copy command</T>
              </Button>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function ReclaimRow({
  environmentId,
  label,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: DatabaseStorageStatus;
}) {
  const m = useMessages();
  const gt = useGT();
  const reclaim = useAtomCommand(serverEnvironment.reclaimDatabaseSpace);
  const [confirming, setConfirming] = useState(false);
  const [requested, setRequested] = useState(false);
  // A failed repair reports back after the restart, which ends the wait.
  const restarting = requested && status.reclaimFailure === undefined;
  const minutes = databaseReclaimMinutes(status);
  const amount = formatGiB(status.reclaimableBytes);
  const start = async () => {
    setConfirming(false);
    setRequested(true);
    const result = await reclaim({ environmentId, input: {} });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Reclaiming ${{ amount }} on ${{ environment: label }}`,
        description: gt`Fox there restarts and is back in about ${{ minutes }} min.`,
      });
      return;
    }
    setRequested(false);
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not reclaim space on ${{ environment: label }}`,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`An error occurred.`,
    });
  };
  return (
    <SettingsRow
      title={gt`${{ amount }} on ${{ environment: label }}`}
      description={
        status.reclaimFailure !== undefined
          ? gt`The last attempt failed: ${{ reason: status.reclaimFailure }}`
          : status.incrementalVacuumEnabled
            ? gt`Shrinks on its own over time. Reclaiming it now restarts Fox there. It will be offline for about ${{ minutes }} min.`
            : gt`Restarts Fox there. It will be offline for about ${{ minutes }} min.`
      }
      control={
        <>
          <Button
            variant="outline"
            size="xs"
            disabled={restarting}
            onClick={() => setConfirming(true)}
          >
            {restarting ? gt`Restarting…` : gt`Reclaim`}
          </Button>
          <AlertDialog open={confirming} onOpenChange={setConfirming}>
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <T>
                    Reclaim <Var>{amount}</Var> on <Var>{label}</Var>?
                  </T>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <T>
                    Fox on <Var>{label}</Var> stops, rebuilds its database, and starts again. It
                    will be offline for about <Var>{minutes}</Var> min. Running agents stop when it
                    restarts.
                  </T>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" />}>
                  <T>Cancel</T>
                </AlertDialogClose>
                <Button onClick={() => void start()}>
                  <T>Restart and reclaim</T>
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        </>
      }
    />
  );
}

const databaseStorageAtom = environmentAtomList("web-safety-copies", (environmentId) =>
  serverEnvironment.databaseStorage({ environmentId, input: {} }),
);
const removePermissionsAtom = environmentAtomList(
  "web-safety-copies-permissions",
  serverEnvironment.removeOldSafetyCopies.permissionAtom,
);

/** The copies of the database from before updates, on every computer that has some. */
export function SafetyCopiesSection({
  environments,
}: {
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const gt = useGT();
  const key = environmentIdsKey(environments.map(({ environmentId }) => environmentId));
  const statuses = useAtomValue(databaseStorageAtom(key));
  const permissions = useAtomValue(removePermissionsAtom(key));
  const rows = environments.flatMap((environment, index) => {
    const status = statuses[index]!;
    const copies = status._tag === "Success" ? status.value?.safetyCopies : undefined;
    return copies === undefined || copies.count === 0
      ? []
      : [{ ...environment, copies, allowed: permissions[index]! }];
  });
  if (rows.length === 0) return null;
  return (
    <SettingsSection id="storage-safety-copies" title={gt`Copies from before updates`}>
      {rows.map((row) => (
        <SafetyCopiesRow key={row.environmentId} {...row} named={environments.length > 1} />
      ))}
    </SettingsSection>
  );
}

function SafetyCopiesRow({
  environmentId,
  label,
  copies,
  allowed,
  named,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly copies: SafetyCopies;
  readonly allowed: boolean;
  readonly named: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const remove = useAtomCommand(serverEnvironment.removeOldSafetyCopies);
  const [removing, setRemoving] = useState(false);
  const size = formatBytes(copies.bytes);
  const amount = gt`${plural(
    { count: copies.count },
    {
      one: part`${{ count: copies.count }} copy, ${{ size }}`,
      other: part`${{ count: copies.count }} copies, ${{ size }}`,
    },
  )}`;
  const start = async () => {
    setRemoving(true);
    const result = await remove({ environmentId, input: {} });
    setRemoving(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not remove old copies on ${{ environment: label }}`,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`An error occurred.`,
    });
  };
  return (
    <SettingsRow
      title={named ? `${label}: ${amount}` : amount}
      description={
        copies.oldCount > 0
          ? gt`Old copies use ${{ size: formatBytes(copies.oldBytes) }}. Fox keeps the newest three and all from the last 14 days.`
          : gt`Nothing to remove. Fox keeps the newest three and all from the last 14 days.`
      }
      control={
        <Button
          variant="outline"
          size="sm"
          disabled={removing || !allowed || copies.oldCount === 0}
          onClick={() => void start()}
        >
          {removing ? gt`Removing…` : gt`Remove old copies`}
        </Button>
      }
    />
  );
}
