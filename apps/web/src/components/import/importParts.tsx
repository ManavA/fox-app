import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { part, plural, T, useGT } from "gt-react";

/** The value of a command, or its failure thrown; a stopped command throws an AbortError. */
export function commandValue<A, E>(result: AtomCommandResult<A, E>): A {
  if (result._tag === "Success") return result.value;
  if (isAtomCommandInterrupted(result)) throw new DOMException("Stopped", "AbortError");
  throw squashAtomCommandFailure(result);
}

export const isAbortError = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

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
        className="h-full bg-primary transition-[width] duration-200 forced-colors:bg-[Highlight]"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** What an import did, in plain words. Shared by both kinds of import. */
export function ImportOutcomeText({
  importedCount,
  existingCount = 0,
  skippedCount,
  stopped,
}: {
  readonly importedCount: number;
  readonly existingCount?: number;
  readonly skippedCount: number;
  readonly stopped: boolean;
}) {
  const gt = useGT();
  return (
    <div role="status" className="space-y-2 text-sm">
      <p className="font-medium">
        {stopped ? `${gt`Import stopped.`} ` : ""}
        {importedCount === 0
          ? gt`No new chats were added.`
          : gt`${plural(
              { count: importedCount },
              {
                one: part`Imported ${{ count: importedCount }} chat.`,
                other: part`Imported ${{ count: importedCount }} chats.`,
              },
            )}`}
      </p>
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
      {importedCount > 0 ? (
        <p className="text-muted-foreground">
          <T>
            Find them in the sidebar under Settled, with their original titles and dates. Open one
            and send a message to continue it with any agent.
          </T>
        </p>
      ) : null}
    </div>
  );
}
