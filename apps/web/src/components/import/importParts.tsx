import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  IMPORT_FREE_SPACE_RESERVE_BYTES,
  ImportDiskFullError,
} from "@t3tools/contracts/agentSessions";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react";

import { formatBytes } from "../../lib/formatBytes";
import { Alert } from "../ui/alert";

/** Below this, the space an import takes is not worth a line of text. */
const NOTABLE_IMPORT_BYTES = 100 * 1024 * 1024;

export const isDiskFullError = Schema.is(ImportDiskFullError);

/** The value of a command, or its failure thrown; a stopped command throws an AbortError. */
export function commandValue<A, E>(result: AtomCommandResult<A, E>): A {
  if (result._tag === "Success") return result.value;
  if (isAtomCommandInterrupted(result)) throw new DOMException("Stopped", "AbortError");
  throw squashAtomCommandFailure(result);
}

export const isAbortError = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

/** The scan never makes macOS ask about a folder before the person picks one. */
export function UnreadHomesNote({ homes }: { readonly homes: ReadonlyArray<string> | undefined }) {
  const gt = useGT();
  if (homes === undefined || homes.length === 0) return null;
  return (
    <p role="status" className="text-xs break-words text-muted-foreground">
      {gt`Fox did not look in ${{ folders: homes.join(", ") }}, because macOS asks you before an app may read there. Chats from there may be missing.`}
    </p>
  );
}

export function useImportErrorText() {
  const gt = useGT();
  const m = useMessages();
  return (cause: unknown) =>
    isDiskFullError(cause)
      ? gt`The disk is almost full, so Fox stopped. Free up some space first.`
      : thrownErrorMessage(cause, m);
}

/** Says how much space a large import takes, and warns when the disk may not have it. */
export function ImportSpaceNote({
  neededBytes,
  freeBytes,
}: {
  readonly neededBytes: number;
  readonly freeBytes: number | null | undefined;
}) {
  const gt = useGT();
  if (
    neededBytes > 0 &&
    freeBytes != null &&
    freeBytes < neededBytes + IMPORT_FREE_SPACE_RESERVE_BYTES
  ) {
    return (
      <Alert variant="warning">
        {gt`This may not fit on the disk: it needs about ${{ needed: formatBytes(neededBytes) }}, and ${{ free: formatBytes(freeBytes) }} is free. Fox stops while 1 GB is still free and keeps the chats it has imported.`}
      </Alert>
    );
  }
  return neededBytes < NOTABLE_IMPORT_BYTES ? null : (
    <p className="text-xs text-muted-foreground">
      {gt`Needs about ${{ needed: formatBytes(neededBytes) }} of disk space.`}
    </p>
  );
}

export function ImportProgressBar({ label, value }: { label: string; value: number }) {
  const percent = Math.round(Math.min(Math.max(value, 0), 1) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="h-1 overflow-hidden rounded-full bg-muted forced-colors:border"
    >
      <div
        className="h-full bg-primary forced-colors:bg-[Highlight]"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** What an import did, in plain words. Shared by both kinds of import. */
export function ImportOutcomeText({
  importedCount,
  newerCount = 0,
  updatedCount = 0,
  existingCount = 0,
  continuedCount = 0,
  skippedCount,
  stopped,
}: {
  readonly importedCount: number;
  readonly newerCount?: number;
  readonly updatedCount?: number;
  readonly existingCount?: number;
  readonly continuedCount?: number;
  readonly skippedCount: number;
  readonly stopped: boolean;
}) {
  const gt = useGT();
  return (
    <div role="status" className="space-y-2 text-sm">
      <p className="font-medium">
        {stopped ? `${gt`Import stopped.`} ` : ""}
        {importedCount === 0 && newerCount === 0 && updatedCount === 0
          ? gt`No new chats were added.`
          : importedCount === 0
            ? null
            : gt`${plural(
                { count: importedCount },
                {
                  one: part`Imported ${{ count: importedCount }} chat.`,
                  other: part`Imported ${{ count: importedCount }} chats.`,
                },
              )}`}
      </p>
      {newerCount > 0 ? (
        <p>
          {gt`${plural(
            { count: newerCount },
            {
              one: part`${{ count: newerCount }} chat changed after you imported it. Fox kept your chat and added the newer version as a separate one.`,
              other: part`${{ count: newerCount }} chats changed after you imported them. Fox kept your chats and added the newer versions as separate ones.`,
            },
          )}`}
        </p>
      ) : null}
      {updatedCount > 0 ? (
        <p>
          {gt`${plural(
            { count: updatedCount },
            {
              one: part`${{ count: updatedCount }} chat already in Fox got its new messages.`,
              other: part`${{ count: updatedCount }} chats already in Fox got their new messages.`,
            },
          )}`}
        </p>
      ) : null}
      {existingCount > 0 ? (
        <p className="text-muted-foreground">
          {gt`${plural(
            { count: existingCount },
            {
              one: part`${{ count: existingCount }} chat was already in Fox.`,
              other: part`${{ count: existingCount }} chats were already in Fox.`,
            },
          )}`}
        </p>
      ) : null}
      {continuedCount > 0 ? (
        <p className="text-muted-foreground">
          {gt`${plural(
            { count: continuedCount },
            {
              one: part`${{ count: continuedCount }} chat you continued in Fox was left as it is.`,
              other: part`${{ count: continuedCount }} chats you continued in Fox were left as they are.`,
            },
          )}`}
        </p>
      ) : null}
      {skippedCount > 0 ? (
        <p className="text-muted-foreground">
          {gt`${plural(
            { count: skippedCount },
            {
              one: part`${{ count: skippedCount }} chat could not be imported.`,
              other: part`${{ count: skippedCount }} chats could not be imported.`,
            },
          )}`}
        </p>
      ) : null}
      {importedCount + newerCount > 0 ? (
        <p className="text-muted-foreground">
          <T>
            Find them in the sidebar under Done, with their original titles and dates. Open one and
            send a message to continue it with any agent.
          </T>
        </p>
      ) : null}
    </div>
  );
}
