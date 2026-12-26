import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { foxRadarPrompt, foxRadarSides } from "@t3tools/client-runtime/state/fox";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FoxRadarResult, FoxRadarRow, FoxReadyResult } from "@t3tools/contracts/fox";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, useGT } from "gt-react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { readThreadShell } from "../../state/entities";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { FoxLocation } from "./FoxLocation";
import { FoxAskAgent, FoxSection } from "./FoxSection";
import type { FoxWorkspace } from "./foxWorkspace";
import { useFoxCheckoutThreads } from "./useFoxCheckoutThreads";

interface FoxRadarSectionProps {
  readonly ready: FoxReadyResult;
  readonly workspace: FoxWorkspace;
  /** From radar's own answer, which says which folder a checkout is. Empty until it arrives. */
  readonly checkouts: FoxRadarResult["checkouts"];
}

export function FoxRadarSection({ ready, workspace, checkouts }: FoxRadarSectionProps) {
  const gt = useGT();
  const { radar } = ready;
  return (
    <FoxSection title={gt`Other work`} status={radar.status}>
      {radar.status === "unknown" ? (
        <p>{gt`Fox could not compare this branch with other checkouts.`}</p>
      ) : radar.status === "not_needed" ? (
        <p>{gt`No other checkout has work to compare.`}</p>
      ) : radar.rows.length === 0 ? (
        <p>{gt`No other checkout changes the code this branch changes.`}</p>
      ) : (
        <RadarRows ready={ready} workspace={workspace} checkouts={checkouts} />
      )}
    </FoxSection>
  );
}

function RadarRows({ ready, workspace, checkouts }: FoxRadarSectionProps) {
  const gt = useGT();
  const { rows, conflicts, risks } = ready.radar;
  const threads = useFoxCheckoutThreads(workspace, checkouts);
  const omitted = (conflicts ?? 0) + (risks ?? 0) - rows.length;
  const settled = (row: FoxRadarRow) =>
    threads.get(foxRadarSides(row, ready).other.checkout)?.[0]?.settled === true;
  return (
    <>
      <ul className="flex w-full flex-col gap-3">
        {rows
          .toSorted((left, right) => Number(settled(left)) - Number(settled(right)))
          .map((row) => {
            const { checkout } = foxRadarSides(row, ready).other;
            return (
              <RadarRow
                key={JSON.stringify([row.kind, row.definition, row.left, row.right])}
                row={row}
                ready={ready}
                workspace={workspace}
                dirty={checkouts.find(({ name }) => name === checkout)?.dirty}
                threads={threads.get(checkout) ?? []}
              />
            );
          })}
      </ul>
      {omitted > 0 ? (
        <p>
          {gt`${plural(
            { count: omitted },
            {
              one: part`${{ count: omitted }} more row omitted.`,
              other: part`${{ count: omitted }} more rows omitted.`,
            },
          )}`}
        </p>
      ) : null}
      <FoxAskAgent
        workspace={workspace}
        prompt={() => foxRadarPrompt(ready, (name) => threads.get(name)?.[0]?.title ?? null)}
      />
    </>
  );
}

function RadarRow({
  row,
  ready,
  workspace,
  dirty,
  threads,
}: {
  readonly row: FoxRadarRow;
  readonly ready: FoxReadyResult;
  readonly workspace: FoxWorkspace;
  /** Undefined until radar has answered. */
  readonly dirty: boolean | undefined;
  readonly threads: ReadonlyArray<{ readonly id: ThreadId; readonly title: string }>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const { mine, other, mineIsLeft } = foxRadarSides(row, ready);
  const { definition } = row;
  const { threadRef } = workspace;
  const [thread] = threads;
  const openThread = (threadId: ThreadId) => {
    const ref = scopeThreadRef(threadRef.environmentId, threadId);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        resolveThreadOpenRoute(ref, readThreadShell(ref), view !== window),
      ),
    });
  };
  const what = () => {
    switch (row.kind) {
      case "stale_call":
        return mineIsLeft
          ? gt`Calls the old form of ${{ definition }}, which this branch changed.`
          : other.change === "removed"
            ? gt`Removed or renamed ${{ definition }}, which this branch still calls.`
            : gt`Changed the signature of ${{ definition }}. This branch calls the old form.`;
      case "same_definition":
        return other.change === "removed"
          ? gt`Removed or renamed ${{ definition }}, which this branch edits.`
          : mine.change === "removed"
            ? gt`Edits ${{ definition }}, which this branch removed or renamed.`
            : gt`Also changed ${{ definition }}, in a different way.`;
      case "duplicate_definition":
        return gt`Also added a ${{ definition }}.`;
      case "changed_callee":
        return mineIsLeft
          ? gt`Changed code that calls ${{ definition }}, whose body this branch changed.`
          : gt`Changed the body of ${{ definition }}, which this branch calls.`;
    }
  };
  return (
    <li className="flex flex-col items-start gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {thread ? (
          <button
            type="button"
            dir={textDirection(thread.title)}
            className="cursor-pointer rounded-sm text-start font-medium text-foreground underline-offset-2 wrap-anywhere hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => openThread(thread.id)}
          >
            {thread.title}
          </button>
        ) : null}
        <span className="font-mono text-xs break-all">{other.checkout}</span>
        {row.level === "conflict" ? (
          <Badge size="sm" variant={row.certainty === "certain" ? "error" : "warning"}>
            {gt({ context: "two changes that do not fit together" })`Conflict`}
          </Badge>
        ) : (
          <Badge size="sm" variant="secondary">
            {gt({ context: "two changes that may not fit together" })`Risk`}
          </Badge>
        )}
        <Badge size="sm" variant="outline">
          {row.certainty === "certain"
            ? gt`Certain`
            : gt({ context: "noun, a finding without proof" })`Guess`}
        </Badge>
      </div>
      {threads.length > 1 ? (
        <span className="text-xs">
          {gt`${plural(
            { count: threads.length - 1 },
            {
              one: part`${{ count: threads.length - 1 }} more thread works in this checkout.`,
              other: part`${{ count: threads.length - 1 }} more threads work in this checkout.`,
            },
          )}`}
        </span>
      ) : null}
      <FoxLocation threadRef={threadRef} {...other} />
      <p className="text-foreground wrap-anywhere">{what()}</p>
      <div className="flex flex-wrap items-baseline gap-x-1.5 text-xs">
        <span>{gt({
          context: "label before a place in this branch's code",
        })`On this branch:`}</span>
        <FoxLocation threadRef={threadRef} {...mine} />
      </div>
      <p className="text-xs">
        {row.git === "clean"
          ? gt`Git merges this file without a conflict, so it gives no warning.`
          : row.git === "conflict"
            ? gt`Git reports a conflict in this file.`
            : gt`Fox does not know how Git merges this file.`}{" "}
        {dirty === undefined
          ? null
          : dirty
            ? gt`The other checkout has uncommitted work, which this check includes.`
            : gt`The other checkout has no uncommitted work.`}
      </p>
    </li>
  );
}
