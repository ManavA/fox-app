import type { SelectedLineRange } from "@pierre/diffs";
import {
  nextOpenPart,
  reviewProgress,
  reviewQueue,
  reviewSections,
  reviewStep,
  shownPart,
} from "@t3tools/client-runtime/state/reviewOrder";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  ReviewOrderInput,
  ReviewOrderResult,
  ReviewPart,
  ReviewUndonePart,
} from "@t3tools/contracts/reviewOrder";
import { fileBasename } from "@t3tools/shared/path";
import { part as plurals, plural, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ListIcon,
  MessageSquarePlusIcon,
  Undo2Icon,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useAtomValue } from "@effect/atom-react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { readRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { buildFileDiffEntries, getRenderablePatch } from "~/lib/diffRendering";
import { cn } from "~/lib/utils";
import { buildDiffReviewComment } from "~/reviewCommentContext";
import { useRightPanelStore } from "~/rightPanelStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironmentQuery } from "~/state/query";
import { reviewOrderEnvironment } from "~/state/reviewOrder";
import { useAtomCommand } from "~/state/use-atom-command";

import { DiffStatLabel } from "../chat/DiffStatLabel";
import { showThreadMoment } from "../chat/threadMomentStore";
import { nextFileCommentId } from "../files/fileCommentAnnotations";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { AnnotatableCodeView } from "./AnnotatableCodeView";
import { DiffCommentAnnotation } from "./DiffCommentAnnotation";
import type { StyledDiffCodeViewOptions } from "./StyledDiffCodeView";
import { partFailureText } from "./partFailure";
import { reviewProofText, reviewReasonText } from "./reviewOrderText";
import { swipeDirection } from "./reviewSwipe";

export interface ReviewOrderViewProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly input: ReviewOrderInput;
  readonly workspaceRevision: string | null | undefined;
  readonly statusRevision: string | undefined;
  readonly sectionId: string;
  readonly sectionTitle: string;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly options: StyledDiffCodeViewOptions<any>;
  readonly onOpenPlace: (path: string, line: number) => void;
}

type Chosen = Pick<ReviewPart, "id" | "path" | "symbol" | "startLine">;

/** A comment being written, kept with the part it is about. */
interface PartDraft {
  readonly part: Chosen;
  readonly text: string;
}
/** What the person marked. The first answer read after `savedDuring` counts instead. */
interface LocalMark {
  readonly looked: boolean;
  readonly savedDuring?: ReviewOrderResult;
}

/** An edit gives a part a new id, so its draft also follows the path and the symbol. */
const isDraftOf = (draft: PartDraft, parts: ReadonlyArray<ReviewPart>, part: ReviewPart) =>
  draft.part.path === part.path &&
  draft.part.symbol === part.symbol &&
  shownPart(parts, draft.part)?.id === part.id;

const nameOf = (part: ReviewPart) => part.symbol ?? fileBasename(part.path);

const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

export default function ReviewOrderView(props: ReviewOrderViewProps) {
  const gt = useGT();
  const { environmentId, input } = props;
  const query = useEnvironmentQuery(
    revisionedQuery(
      reviewOrderEnvironment.order({ environmentId, input }),
      props.workspaceRevision,
      props.statusRevision === undefined ? {} : { detail: props.statusRevision },
    ),
  );
  if (query.data === null) {
    return query.error === null ? (
      <LoadingOrder />
    ) : (
      <Notice>
        <p>{query.error}</p>
        <Button size="sm" variant="outline" onClick={query.refresh}>
          {gt`Try again`}
        </Button>
      </Notice>
    );
  }
  if (query.data.parts.length === 0 && query.data.undone.length === 0) {
    return (
      <Notice>
        <p>{query.data.skipped.length > 0 ? null : gt`No changes.`}</p>
        <SkippedFiles order={query.data} />
      </Notice>
    );
  }
  return (
    <OrderedParts
      {...props}
      order={query.data}
      stale={query.error}
      refresh={query.refresh}
      key={props.sectionId}
    />
  );
}

function Notice({ children }: { readonly children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

function LoadingOrder() {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Reading the changes`}
      className="flex flex-1 flex-col gap-4 p-4"
    >
      <Skeleton className="h-5 w-2/5" />
      <Skeleton className="h-4 w-3/5" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

function OrderedParts({
  order,
  stale,
  refresh,
  ...props
}: ReviewOrderViewProps & {
  readonly order: ReviewOrderResult;
  readonly stale: string | null;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, input } = props;
  const coarse = useMediaQuery({ pointer: "coarse" });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [drafts, setDrafts] = useState<ReadonlyArray<PartDraft>>([]);
  const [undoing, setUndoing] = useState(false);
  // The answer of the server takes a moment, so a mark shows at once.
  const [marks, setMarks] = useState<ReadonlyMap<string, LocalMark>>(() => new Map());
  const canMark = useAtomValue(reviewOrderEnvironment.markParts.permissionAtom(environmentId));
  const canEdit = useAtomValue(reviewOrderEnvironment.undoPart.permissionAtom(environmentId));
  const markParts = useAtomCommand(reviewOrderEnvironment.markParts, { reportFailure: false });
  const undoPart = useAtomCommand(reviewOrderEnvironment.undoPart, { reportFailure: false });
  const redoPart = useAtomCommand(reviewOrderEnvironment.redoPart, { reportFailure: false });
  const comments = useComposerDraftStore(
    (store) =>
      store
        .getComposerDraft(props.composerDraftTarget)
        ?.reviewComments.filter(
          (comment) => comment.sectionId === props.sectionId && comment.text.trim() !== "",
        ).length ?? 0,
  );

  const parts = order.parts.map((part) => {
    const mark = marks.get(part.id);
    return mark === undefined ||
      mark.looked === part.looked ||
      (mark.savedDuring !== undefined && mark.savedDuring !== order)
      ? part
      : { ...part, looked: mark.looked };
  });
  const queue = reviewQueue(parts);
  const progress = reviewProgress(queue);
  const shown = shownPart(parts, chosen);
  const at = queue.findIndex((part) => part.id === shown?.id);
  const draft = shown && drafts.find((entry) => isDraftOf(entry, parts, shown));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the one-key steps need focus inside the view when it opens
  useEffect(() => {
    if (!document.activeElement?.closest(TYPING)) rootRef.current?.focus({ preventScroll: true });
  }, []);

  const choose = (part: ReviewPart | null) => {
    if (part === null) return;
    setChosen(part);
    setDrafts((current) => current.filter((entry) => entry.text.trim() !== ""));
    setListOpen(false);
  };
  const comment = (part: ReviewPart) => {
    if (draft) rootRef.current?.querySelector("textarea")?.focus();
    else setDrafts((current) => [...current, { part, text: "" }]);
  };
  const settleMark = useStableCallback((partId: string, mark: LocalMark, saved: boolean) =>
    setMarks((current) => {
      if (current.get(partId) !== mark) return current;
      const next = new Map(current);
      if (saved) next.set(partId, { ...mark, savedDuring: order });
      else next.delete(partId);
      return next;
    }),
  );
  const step = (delta: 1 | -1) => choose(reviewStep(queue, shown?.id ?? null, delta));
  const mark = async (part: ReviewPart, looked: boolean) => {
    if (!canMark) return;
    const local: LocalMark = { looked };
    setMarks((current) => new Map(current).set(part.id, local));
    if (looked) choose(nextOpenPart(queue, part.id) ?? part);
    const result = await markParts({
      environmentId,
      input: { cwd: input.cwd, partIds: [part.id], looked },
    });
    settleMark(part.id, local, result._tag === "Success");
    if (result._tag === "Success") {
      refresh();
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`The mark on ${{ name: nameOf(part) }} was not saved`,
      description: partFailureText(result, m),
    });
  };
  const restore = async (undoId: string, name: string) => {
    const result = await redoPart({ environmentId, input: { cwd: input.cwd, undoId } });
    refresh();
    if (result._tag === "Success") return;
    toastManager.add({
      type: "error",
      title: gt`Could not restore ${{ file: name }}`,
      description: partFailureText(result, m),
    });
  };
  const undo = async (part: ReviewPart) => {
    if (!canEdit || !part.canUndo || undoing) return;
    setUndoing(true);
    const result = await undoPart({ environmentId, input: { order: input, partId: part.id } });
    setUndoing(false);
    refresh();
    if (result._tag === "Success") {
      choose(nextOpenPart(queue, part.id));
      const notice = toastManager.add({
        type: "success",
        title: gt`Part undone`,
        description: part.symbol ?? part.path,
        actionProps: {
          children: gt({ context: "verb, brings an undone change back" })`Restore`,
          onClick: () => {
            toastManager.close(notice);
            void restore(result.value.undoId, nameOf(part));
          },
        },
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not undo ${{ name: nameOf(part) }}`,
      description: partFailureText(result, m),
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      (event.target instanceof Element && event.target.closest(TYPING))
    ) {
      return;
    }
    const actions: Record<string, (() => void) | undefined> = {
      KeyJ: () => step(1),
      KeyK: () => step(-1),
      ...(shown && at !== -1 ? { KeyV: () => void mark(shown, !shown.looked) } : {}),
      ...(shown ? { KeyC: () => comment(shown), KeyU: () => void undo(shown) } : {}),
    };
    const action = actions[event.code];
    if (!action || (event.repeat && event.code !== "KeyJ" && event.code !== "KeyK")) return;
    event.preventDefault();
    action();
  };
  const touch = useRef<{ readonly x: number; readonly y: number } | null>(null);

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={gt`Changes by importance`}
      aria-keyshortcuts="J K V C U"
      tabIndex={-1}
      className="@container/review flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      onKeyDown={onKeyDown}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border/70 px-2">
        <Button
          size={coarse ? "icon" : "icon-sm"}
          variant="ghost"
          aria-label={gt`Previous part`}
          disabled={at <= 0}
          onClick={() => step(-1)}
        >
          <ChevronLeftIcon className="rtl:rotate-180" />
        </Button>
        <Button
          size={coarse ? "icon" : "icon-sm"}
          variant="ghost"
          aria-label={gt`Next part`}
          disabled={at !== -1 && at >= queue.length - 1}
          onClick={() => step(1)}
        >
          <ChevronRightIcon className="rtl:rotate-180" />
        </Button>
        <span
          className="hidden items-center gap-1 @3xl/review:flex pointer-coarse:hidden"
          aria-hidden
        >
          <Kbd>K</Kbd>
          <Kbd>J</Kbd>
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="@3xl/review:hidden"
          aria-expanded={listOpen}
          onClick={() => setListOpen(!listOpen)}
        >
          <ListIcon />
          {at === -1
            ? gt`All parts`
            : gt`Part ${{ position: at + 1 }} of ${{ total: queue.length }}`}
        </Button>
        <Progress {...progress} />
      </div>
      {stale === null ? null : (
        <p role="status" className="shrink-0 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          {gt`Not up to date.`} {stale}
        </p>
      )}
      {order.truncated ? (
        <p role="status" className="shrink-0 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          {gt`This change is too large. Not every part is here.`}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={gt`Parts`}
          className={cn(
            "min-h-0 w-full shrink-0 overflow-y-auto p-2 @3xl/review:block @3xl/review:w-72 @3xl/review:border-e @3xl/review:border-border/70",
            !listOpen && "hidden",
          )}
        >
          <PartList parts={parts} shownId={shown?.id ?? null} onChoose={choose} />
          <UndoneParts
            order={order}
            canEdit={canEdit}
            onRestore={(entry) =>
              void restore(entry.undoId, entry.symbol ?? fileBasename(entry.path))
            }
          />
          <SkippedFiles order={order} />
        </nav>
        {shown === null ? (
          <Notice>
            <p>{gt`No changes left.`}</p>
          </Notice>
        ) : (
          <div
            className={cn(
              "min-h-0 min-w-0 flex-1 flex-col @3xl/review:flex",
              listOpen ? "hidden" : "flex",
            )}
            onTouchStart={(event) => {
              const first = event.touches.item(0);
              touch.current =
                event.touches.length === 1 && first ? { x: first.clientX, y: first.clientY } : null;
            }}
            onTouchEnd={(event) => {
              const last = event.changedTouches.item(0);
              if (!touch.current || !last) return;
              const direction = swipeDirection(
                last.clientX - touch.current.x,
                last.clientY - touch.current.y,
                event.nativeEvent.composedPath(),
              );
              touch.current = null;
              if (direction !== null) step(direction);
            }}
          >
            <PartView
              {...props}
              part={shown}
              order={order}
              cause={parts.find((part) => part.id === shown.follows) ?? null}
              onChoose={choose}
            />
            {draft ? (
              <PartComment
                {...props}
                key={draft.part.id}
                part={shown}
                draft={draft}
                onTextChange={(text) =>
                  setDrafts((current) =>
                    current.map((entry) =>
                      entry.part.id === draft.part.id ? { ...entry, text } : entry,
                    ),
                  )
                }
                onClose={() => {
                  setDrafts((current) =>
                    current.filter((entry) => entry.part.id !== draft.part.id),
                  );
                  rootRef.current?.focus({ preventScroll: true });
                }}
              />
            ) : (
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/70 px-2 py-2">
                {canEdit && shown.canUndo ? (
                  <Button
                    size={coarse ? "default" : "sm"}
                    variant="ghost"
                    disabled={undoing}
                    onClick={() => void undo(shown)}
                  >
                    <Undo2Icon />
                    {gt`Undo this part`}
                  </Button>
                ) : null}
                <Button
                  size={coarse ? "default" : "sm"}
                  variant="ghost"
                  aria-label={gt({ context: "verb, submit button" })`Comment`}
                  onClick={() => comment(shown)}
                >
                  <MessageSquarePlusIcon />
                  <span className="hidden @sm/review:inline">
                    {gt({ context: "verb, submit button" })`Comment`}
                  </span>
                </Button>
                {comments > 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {gt`${plural(
                      { count: comments },
                      {
                        one: plurals`${{ count: comments }} comment in the next message`,
                        other: plurals`${{ count: comments }} comments in the next message`,
                      },
                    )}`}
                  </span>
                ) : null}
                {canMark && at !== -1 ? (
                  <Button
                    className="ms-auto"
                    size={coarse ? "default" : "sm"}
                    variant={shown.looked ? "secondary" : "default"}
                    aria-pressed={shown.looked}
                    onClick={() => void mark(shown, !shown.looked)}
                  >
                    <CheckIcon />
                    {gt`Looked at`}
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Progress({ looked, total }: { readonly looked: number; readonly total: number }) {
  const gt = useGT();
  if (total === 0) return null;
  const label = gt`${{ looked }} of ${{ total }} looked at`;
  return (
    <div className="ms-auto flex min-w-0 items-center gap-2">
      <span className="truncate text-xs text-muted-foreground tabular-nums">{label}</span>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={looked}
        className="hidden h-1 w-24 overflow-hidden rounded-full bg-muted @lg/review:block"
      >
        <div
          className="h-full origin-left bg-primary transition-transform motion-move motion-reduce:transition-none rtl:origin-right"
          style={{ transform: `scaleX(${looked / total})` }}
        />
      </div>
    </div>
  );
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function PartList({
  parts,
  shownId,
  onChoose,
}: {
  readonly parts: ReadonlyArray<ReviewPart>;
  readonly shownId: string | null;
  readonly onChoose: (part: ReviewPart) => void;
}) {
  const gt = useGT();
  const [unfolded, setUnfolded] = useState(false);
  return reviewSections(parts).map(({ group, parts: rows }) => {
    const lines = rows.reduce((total, row) => total + row.additions + row.deletions, 0);
    if (group === "mechanical") {
      return (
        <section key={group} className="mt-2">
          <Button
            size="sm"
            variant="ghost-muted"
            className="w-full justify-start"
            aria-expanded={unfolded}
            onClick={() => setUnfolded(!unfolded)}
          >
            <ChevronDownIcon className={cn("transition-transform", !unfolded && "-rotate-90")} />
            <span className="truncate">
              {gt`Mechanical: ${{ count: rows.length }}, lines: ${{ lines }}`}
            </span>
          </Button>
          {unfolded ? (
            <PartRows rows={rows} shownId={shownId} onChoose={onChoose} mechanical />
          ) : null}
        </section>
      );
    }
    return (
      <section key={group} className="mb-2">
        <h3 className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          {group === "first" ? gt`Look here first` : gt`Other changes`}
        </h3>
        <PartRows rows={rows} shownId={shownId} onChoose={onChoose} />
      </section>
    );
  });
}

function PartRows({
  rows,
  shownId,
  onChoose,
  mechanical = false,
}: {
  readonly rows: ReadonlyArray<ReviewPart>;
  readonly shownId: string | null;
  readonly onChoose: (part: ReviewPart) => void;
  readonly mechanical?: boolean;
}) {
  const gt = useGT();
  return (
    <ul>
      {rows.map((row) => {
        const why = mechanical
          ? reviewProofText(gt, row)
          : row.reasons.map((reason) => reviewReasonText(gt, reason)).find((text) => text !== null);
        return (
          <li
            key={row.id}
            className={cn(
              "[contain-intrinsic-block-size:auto_48px] [content-visibility:auto]",
              row.group === "follows" && "ps-4",
            )}
          >
            <button
              type="button"
              aria-current={row.id === shownId || undefined}
              className={cn(
                "flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:py-2.5",
                row.id === shownId ? "bg-foreground/[0.08]" : "hover:bg-foreground/[0.04]",
              )}
              onClick={() => onChoose(row)}
            >
              <span className="min-w-0 flex-1">
                <span dir="ltr" className="block truncate">
                  {row.symbol ?? fileName(row.path)}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {why ?? fileName(row.path)}
                </span>
              </span>
              {row.looked && !mechanical ? (
                <CheckIcon
                  role="img"
                  aria-label={gt`Looked at`}
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function UndoneParts({
  order,
  canEdit,
  onRestore,
}: {
  readonly order: ReviewOrderResult;
  readonly canEdit: boolean;
  readonly onRestore: (entry: ReviewUndonePart) => void;
}) {
  const gt = useGT();
  if (order.undone.length === 0) return null;
  return (
    <section className="mt-2">
      <h3 className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{gt`Undone`}</h3>
      <ul>
        {order.undone.map((entry) => (
          <li key={entry.undoId} className="flex items-center gap-2 ps-2 text-sm">
            <span dir="ltr" className="min-w-0 flex-1 break-all">
              {entry.symbol ?? entry.path}
            </span>
            {canEdit ? (
              <Button size="xs" variant="ghost" onClick={() => onRestore(entry)}>
                {gt({ context: "verb, brings an undone change back" })`Restore`}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function SkippedFiles({ order }: { readonly order: ReviewOrderResult }) {
  const gt = useGT();
  if (order.skipped.length === 0) return null;
  const reasons = {
    binary: gt`no text`,
    "too-large": gt`too large`,
    submodule: gt`submodule`,
    unreadable: gt`not readable`,
  };
  return (
    <section className="mt-2 text-start">
      <h3 className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{gt`Not shown`}</h3>
      <ul className="px-2 text-xs text-muted-foreground">
        {order.skipped.slice(0, 50).map(({ path, reason }) => (
          <li key={path} className="break-all">
            {path}, {reasons[reason]}
          </li>
        ))}
        {order.skipped.length > 50 ? (
          <li>{gt`${{ count: order.skipped.length - 50 }} more`}</li>
        ) : null}
      </ul>
    </section>
  );
}

function PartView({
  part,
  order,
  cause,
  onChoose,
  ...props
}: ReviewOrderViewProps & {
  readonly part: ReviewPart;
  readonly order: ReviewOrderResult;
  readonly cause: ReviewPart | null;
  readonly onChoose: (part: ReviewPart) => void;
}) {
  const gt = useGT();
  const { moment } = part;
  const rendered = getRenderablePatch(part.patch, `review-part:${part.id}`);
  const why =
    part.group === "mechanical"
      ? [reviewProofText(gt, part)]
      : part.reasons.flatMap((reason) => reviewReasonText(gt, reason) ?? []);
  return (
    <>
      <header className="flex shrink-0 flex-col gap-1 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          {part.symbol ? (
            <span dir="ltr" className="max-w-1/2 shrink-0 truncate font-medium">
              {part.symbol}
            </span>
          ) : null}
          <button
            type="button"
            dir="ltr"
            className="min-w-0 cursor-pointer rounded-sm text-start font-mono break-all text-xs text-muted-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => props.onOpenPlace(part.path, part.startLine)}
          >
            {part.path}:{part.startLine}
          </button>
          <DiffStatLabel
            additions={part.additions}
            deletions={part.deletions}
            className="ms-auto shrink-0 text-xs"
            layout="inline"
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {why.map((text, index) => (
            <span key={text} className={cn("wrap-anywhere", index > 0 && "text-muted-foreground")}>
              {text}
            </span>
          ))}
          {cause ? (
            <Button
              size="xs"
              variant="ghost-muted"
              className="-ms-2"
              onClick={() => onChoose(cause)}
            >
              {gt`Follows from ${{ name: cause.symbol ?? fileName(cause.path) }}`}
            </Button>
          ) : null}
          {moment ? (
            <Button
              size="xs"
              variant="ghost-muted"
              className="-ms-2"
              onClick={(event) => {
                const threadRef = {
                  environmentId: props.environmentId,
                  threadId: moment.threadId,
                };
                const view = event.currentTarget.ownerDocument.defaultView ?? window;
                // On a small screen the panel covers the chat.
                if (readRightPanelSheetLayout(view)) useRightPanelStore.getState().close(threadRef);
                showThreadMoment(threadRef, { entryId: moment.itemId, runId: moment.runId });
              }}
            >
              {gt`Show the moment`}
            </Button>
          ) : null}
        </div>
      </header>
      {rendered?.kind === "files" ? (
        <AnnotatableCodeView
          key={part.id}
          environmentId={props.environmentId}
          projectId={props.projectId}
          codeViewKey={part.id}
          className="min-h-0 flex-1 overflow-auto"
          files={buildFileDiffEntries(rendered.files).map((entry) => ({
            ...entry,
            filePath: part.path,
            collapsed: false,
          }))}
          pendingFiles={[]}
          sectionId={props.sectionId}
          sectionTitle={props.sectionTitle}
          composerDraftTarget={props.composerDraftTarget}
          options={{ ...props.options, disableFileHeader: true }}
          renderHeaderFilenameSuffix={() => null}
          renderHeaderPrefix={() => null}
          onFileCollapsedChange={() => undefined}
          renderCodeViewFooter={() => <PartFacts part={part} order={order} {...props} />}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          {part.additions + part.deletions > 0 ? (
            <pre className="p-3 font-mono text-xs whitespace-pre-wrap">{part.patch}</pre>
          ) : null}
          <PartFacts part={part} order={order} {...props} />
        </div>
      )}
    </>
  );
}

function Fact({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h4 className="font-medium">{title}</h4>
      {children}
    </section>
  );
}

function PartFacts({
  part,
  order,
  onOpenPlace,
}: Pick<ReviewOrderViewProps, "onOpenPlace"> & {
  readonly part: ReviewPart;
  readonly order: ReviewOrderResult;
}) {
  const gt = useGT();
  const place = (path: string, line: number, note?: string) => (
    <li key={`${path}:${line}`} className="min-w-0">
      <button
        type="button"
        dir="ltr"
        className="max-w-full cursor-pointer rounded-sm text-start font-mono break-all underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => onOpenPlace(path, line)}
      >
        {path}:{line}
      </button>
      {note ? <span className="ms-2 text-muted-foreground">{note}</span> : null}
    </li>
  );
  if (part.group === "mechanical") return null;
  const guessed = order.facts !== "review";
  return (
    <div className="flex flex-col gap-4 px-3 py-4 font-sans text-xs">
      {part.patchTruncated ? <p>{gt`This part is longer than shown.`}</p> : null}
      {part.untouchedCallers.length > 0 ? (
        <Fact
          title={
            part.untouchedCallers.every(({ certain }) => certain)
              ? gt`Callers not changed`
              : gt`Same name in unchanged code`
          }
        >
          <ul className="flex flex-col gap-1">
            {part.untouchedCallers.map(({ path, line }) => place(path, line))}
          </ul>
        </Fact>
      ) : null}
      {part.tests.length > 0 ? (
        <Fact title={guessed ? gt`Tests that name it` : gt`Tests that reach it`}>
          <ul className="flex flex-col gap-1">
            {part.tests.map(({ path, line, name }) => place(path, line, name))}
          </ul>
          <TestRun order={order} />
        </Fact>
      ) : null}
      {part.usuallyChangesWith.length > 0 ? (
        <Fact title={gt`Usually changes too`}>
          <ul className="flex flex-col gap-1">
            {part.usuallyChangesWith.map(({ path, together, of }) =>
              place(path, 1, gt`${{ together }} of ${{ total: of }} times`),
            )}
          </ul>
        </Fact>
      ) : null}
    </div>
  );
}

function TestRun({ order }: { readonly order: ReviewOrderResult }) {
  const gt = useGT();
  const run = order.testRun;
  if (run === null) return <p className="text-muted-foreground">{gt`No test run in this chat.`}</p>;
  const result =
    run.result === "passed"
      ? gt`Last test run passed`
      : run.result === "failed"
        ? gt`Last test run failed`
        : gt`Last test run, result unknown`;
  return (
    <div className="flex flex-col gap-1">
      <p>
        {result}, {run.afterLastEdit ? gt`after the last edit` : gt`before the last edit`},{" "}
        <RelativeTime timestamp={run.finishedAt} />
      </p>
      <code dir="ltr" className="line-clamp-2 break-all text-muted-foreground">
        {run.command}
      </code>
    </div>
  );
}

function PartComment({
  part,
  draft,
  onTextChange,
  onClose,
  ...props
}: ReviewOrderViewProps & {
  readonly part: ReviewPart;
  readonly draft: PartDraft;
  readonly onTextChange: (text: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const rendered = getRenderablePatch(part.patch, `review-part:${part.id}`);
  const fileDiff = rendered?.kind === "files" ? rendered.files[0] : undefined;
  const range: SelectedLineRange | null = fileDiff ? partRange(part.patch) : null;
  return (
    <div className="shrink-0 border-t border-border/70">
      <DiffCommentAnnotation
        environmentId={props.environmentId}
        projectId={props.projectId}
        ownerKey={`review-part:${draft.part.id}`}
        kind="draft"
        rangeLabel={`${part.startLine}-${part.endLine}`}
        text={draft.text}
        onTextChange={onTextChange}
        focusOnMount={draft.text === ""}
        onCancel={onClose}
        onComment={(text) => {
          const comment =
            fileDiff && range
              ? buildDiffReviewComment({
                  id: nextFileCommentId(),
                  sectionId: props.sectionId,
                  sectionTitle: props.sectionTitle,
                  filePath: part.path,
                  fileDiff,
                  range,
                  text,
                })
              : null;
          if (comment === null) {
            toastManager.add({ type: "error", title: gt`This part has no line to comment on` });
            return;
          }
          useComposerDraftStore.getState().addReviewComment(props.composerDraftTarget, comment);
          onClose();
        }}
      />
    </div>
  );
}

/** From the first to the last changed line of a patch. */
export function partRange(patch: string): SelectedLineRange | null {
  let oldLine = 0;
  let newLine = 0;
  const changed: Array<{ readonly line: number; readonly side: "additions" | "deletions" }> = [];
  for (const row of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(row);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
    } else if (oldLine + newLine > 0) {
      if (row.startsWith("+")) changed.push({ line: newLine++, side: "additions" });
      else if (row.startsWith("-")) changed.push({ line: oldLine++, side: "deletions" });
      else if (row.startsWith(" ")) {
        oldLine++;
        newLine++;
      }
    }
  }
  const first = changed[0];
  const last = changed.at(-1);
  return first && last
    ? { start: first.line, side: first.side, end: last.line, endSide: last.side }
    : null;
}
