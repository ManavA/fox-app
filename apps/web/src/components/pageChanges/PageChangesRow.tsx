import { useAtomValue } from "@effect/atom-react";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PageChangesRun } from "@t3tools/contracts/pageChanges";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { part, plural, useGT, useMessages } from "gt-react";
import { AppWindowIcon, ChevronRightIcon } from "lucide-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { previewEnvironment } from "../../state/preview";
import { Button } from "../ui/button";
import { FoxSection } from "../fox/FoxSection";
import { pagesOf } from "./pageViews";
import { openPageChanges, useComparePages, usePageChanges } from "./usePageChanges";

function usePagesLabel() {
  const gt = useGT();
  return (count: number) =>
    gt`${plural({ count }, { one: part`${{ count }} page changed`, other: part`${{ count }} pages changed` })}`;
}

export function PageChangesRow({
  threadRef,
  runId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
}) {
  const label = usePagesLabel();
  const run = usePageChanges(threadRef).snapshot?.runs.find((entry) => entry.runId === runId);
  if (run === undefined || run.changedPages === 0) return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost-muted"
      className="my-1"
      onClick={() => openPageChanges(threadRef, runId)}
    >
      <AppWindowIcon aria-hidden />
      {label(run.changedPages)}
      <ChevronRightIcon aria-hidden />
    </Button>
  );
}

function useOutcome() {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const label = usePagesLabel();
  return (run: PageChangesRun) => {
    if (run.changedPages > 0) return label(run.changedPages);
    const missed = run.reason ?? run.views.find((view) => view.state === "notCompared")?.reason;
    if (missed) return gt`Could not compare: ${{ reason: missed }}`;
    if (run.views.some((view) => view.state === "unsteady")) {
      return gt`Looks different on every load`;
    }
    if (run.views.length === 0) return gt`No page compared`;
    const count = pagesOf(run.views).length;
    const when = formatRelativeTimeLabel(run.comparedAt, m, now);
    return gt`${plural({ count }, { one: part`No visible change on ${{ count }} page, compared ${{ when }}`, other: part`No visible change on ${{ count }} pages, compared ${{ when }}` })}`;
  };
}

export function PageChangesSection({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const outcome = useOutcome();
  const { snapshot, error } = usePageChanges(threadRef);
  const compare = useComparePages();
  const permitted = useAtomValue(
    previewEnvironment.comparePages.permissionAtom(threadRef.environmentId),
  );
  if (error !== null) {
    return (
      <FoxSection title={gt({ context: "web pages" })`Pages`}>
        <p role="alert">{error}</p>
      </FoxSection>
    );
  }
  if (snapshot === null) return null;
  const { comparing, start } = snapshot;
  const run = snapshot.runs[0];
  if (run === undefined && start === null && !comparing) return null;
  const shown = run?.views.some((view) => view.state !== "same") === true;
  return (
    <FoxSection title={gt({ context: "web pages" })`Pages`}>
      <p role="status">
        {comparing ? gt`Comparing…` : run === undefined ? gt`Not compared yet` : outcome(run)}
      </p>
      {start === null || start.allowed || !permitted ? null : (
        <code className="max-w-full rounded-md bg-muted px-2 py-1 text-xs wrap-anywhere text-foreground">
          {start.command}
        </code>
      )}
      <div className="flex flex-wrap gap-2">
        {shown ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => openPageChanges(threadRef, run!.runId)}
          >
            {gt`Show pages`}
          </Button>
        ) : null}
        {permitted ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={comparing}
            onClick={() => void compare(threadRef)}
          >
            {gt`Compare now`}
          </Button>
        ) : null}
        {permitted && start !== null && !start.allowed ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={comparing}
            onClick={() => void compare(threadRef, start.command)}
          >
            {gt`Allow this command and compare`}
          </Button>
        ) : null}
      </div>
    </FoxSection>
  );
}
