import type { ReviewPart, ReviewPartGroup } from "@t3tools/contracts/reviewOrder";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import { projectFileWriteRevision } from "./projectCommands.ts";

export function createReviewOrderAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const serial = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  return {
    order: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:review:order",
      tag: WS_METHODS.reviewGetOrder,
      staleTimeMs: 5_000,
      refreshTrigger: ({ environmentId, input }) =>
        input.commitSha === undefined
          ? projectFileWriteRevision(environmentId, input.cwd)
          : undefined,
    }),
    markParts: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:review:mark-parts",
      tag: WS_METHODS.reviewMarkParts,
      scheduler,
      concurrency: serial,
    }),
    undoPart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:review:undo-part",
      tag: WS_METHODS.reviewUndoPart,
      scheduler,
      concurrency: serial,
    }),
    redoPart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:review:redo-part",
      tag: WS_METHODS.reviewRedoPart,
      scheduler,
      concurrency: serial,
    }),
  };
}

export interface ReviewSection {
  readonly group: Exclude<ReviewPartGroup, "follows">;
  /** Parts that follow from another one stand right after it. */
  readonly parts: ReadonlyArray<ReviewPart>;
}

const SECTION_ORDER = ["first", "other", "mechanical"] as const;

export function reviewSections(parts: ReadonlyArray<ReviewPart>): ReadonlyArray<ReviewSection> {
  return SECTION_ORDER.map((group) => ({
    group,
    parts: parts.filter((part) =>
      group === "first" ? part.group === "first" || part.group === "follows" : part.group === group,
    ),
  })).filter((section) => section.parts.length > 0);
}

/** The parts a person reads one by one. Mechanical ones were read by a program. */
export const reviewQueue = (parts: ReadonlyArray<ReviewPart>): ReadonlyArray<ReviewPart> =>
  parts.filter((part) => part.group !== "mechanical");

export const reviewProgress = (
  queue: ReadonlyArray<ReviewPart>,
): { readonly looked: number; readonly total: number } => ({
  looked: queue.filter((part) => part.looked).length,
  total: queue.length,
});

/** The part `delta` steps away; null at either end. */
export function reviewStep(
  queue: ReadonlyArray<ReviewPart>,
  id: string | null,
  delta: 1 | -1,
): ReviewPart | null {
  const at = queue.findIndex((part) => part.id === id);
  return at === -1 ? (queue[0] ?? null) : (queue[at + delta] ?? null);
}

/** The next open part after this one, from the top again when none is left below; null when done. */
export function nextOpenPart(
  queue: ReadonlyArray<ReviewPart>,
  id: string | null,
): ReviewPart | null {
  const at = queue.findIndex((part) => part.id === id);
  const open = (part: ReviewPart) => !part.looked && part.id !== id;
  return queue.slice(at + 1).find(open) ?? queue.slice(0, Math.max(0, at)).find(open) ?? null;
}

/**
 * The part to show: the chosen one, else, when an edit gave it a new id, the part in its place.
 */
export function shownPart(
  parts: ReadonlyArray<ReviewPart>,
  chosen: Pick<ReviewPart, "id" | "path" | "symbol" | "startLine"> | null,
): ReviewPart | null {
  const queue = reviewQueue(parts);
  const first = queue.find((part) => !part.looked) ?? queue[0] ?? parts[0] ?? null;
  if (chosen === null) return first;
  const same = parts.find((part) => part.id === chosen.id);
  if (same) return same;
  const near = [...parts]
    .filter((part) => part.path === chosen.path)
    .sort(
      (a, b) =>
        Number(b.symbol === chosen.symbol) - Number(a.symbol === chosen.symbol) ||
        Math.abs(a.startLine - chosen.startLine) - Math.abs(b.startLine - chosen.startLine),
    );
  return near[0] ?? first;
}
