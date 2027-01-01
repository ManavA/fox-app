import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  PageChangeArea,
  PagePictureRef,
  PageRect,
  PageViewChange,
} from "@t3tools/contracts/pageChanges";
import { useGT } from "gt-react";
import { type KeyboardEvent, type PointerEvent, useState } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { cn, randomUUID } from "../../lib/utils";
import { readComposerImageBytes } from "../chat/composerAttachmentFiles";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { cutPicture, pageComment } from "./pageComment";
import { PageChoices, usePageName } from "./PageChoices";
import { changedViewFrom, isChangedView, pagesOf } from "./pageViews";
import { usePageChanges } from "./usePageChanges";

type Mode = "sides" | "slider";
type Side = "before" | "after";

// The arrow keys work from the moment the dialog opens.
const focusPictures = (region: HTMLDivElement | null) => region?.focus();

const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

function usePicture(threadRef: ScopedThreadRef, picture: PagePictureRef | null) {
  return useAssetUrlState(
    threadRef.environmentId,
    picture === null ? null : { _tag: "attachment", attachmentId: picture.attachmentId },
  );
}
type PictureUrl = ReturnType<typeof usePicture>;

function Picture({
  picture,
  asset,
  alt,
  className,
}: {
  readonly picture: PagePictureRef;
  readonly asset: PictureUrl;
  readonly alt: string;
  readonly className?: string;
}) {
  const gt = useGT();
  const [broken, setBroken] = useState(false);
  if (asset._tag === "Failure" || broken) {
    return <p role="alert" className="p-4 text-sm">{gt`The picture is gone`}</p>;
  }
  return (
    <div className={className} style={{ aspectRatio: `${picture.width} / ${picture.height}` }}>
      {asset._tag === "Success" ? (
        <img
          src={asset.url}
          alt={alt}
          draggable={false}
          className="block size-full select-none"
          onError={() => setBroken(true)}
        />
      ) : null}
    </div>
  );
}

function Marks({
  view,
  picture,
  side,
  selected,
  onSelect,
}: {
  readonly view: PageViewChange;
  readonly picture: PagePictureRef;
  readonly side: Side;
  readonly selected: PageChangeArea | null;
  readonly onSelect: (area: PageChangeArea) => void;
}) {
  const gt = useGT();
  const height = (picture.height / picture.width) * view.width;
  const place = (rect: PageRect) => ({
    left: percent(rect.x, view.width),
    top: percent(rect.y, height),
    width: percent(rect.width, view.width),
    height: percent(rect.height, height),
  });
  return view.areas.map((area, index) => {
    const rect = area[side];
    return rect === null ? null : (
      <button
        // oxlint-disable-next-line react/no-array-index-key -- areas of a finished comparison never move
        key={index}
        type="button"
        aria-label={gt`Comment on change ${{ number: index + 1 }}`}
        aria-pressed={selected === area}
        className={cn(
          "absolute min-h-2 min-w-2 cursor-pointer rounded-xs ring-2 ring-primary outline-none hover:bg-primary/20 focus-visible:bg-primary/20",
          selected === area && "bg-primary/20",
        )}
        style={place(rect)}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => onSelect(area)}
      />
    );
  });
}

function Comparison({
  page,
  view,
  mode,
  marks,
  before,
  after,
  selected,
  onSelect,
}: {
  readonly page: string;
  readonly view: PageViewChange;
  readonly mode: Mode;
  readonly marks: boolean;
  readonly before: PictureUrl;
  readonly after: PictureUrl;
  readonly selected: PageChangeArea | null;
  readonly onSelect: (area: PageChangeArea) => void;
}) {
  const gt = useGT();
  const [split, setSplit] = useState(50);
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
    else if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = event.currentTarget.getBoundingClientRect();
    setSplit(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)));
  };
  if (view.before !== null && view.after !== null && mode === "slider") {
    return (
      <div className="mx-auto flex flex-col gap-2" style={{ maxWidth: view.width }}>
        <input
          type="range"
          min={0}
          max={100}
          value={split}
          aria-label={gt`Before and after`}
          className="sticky top-0 z-10 w-full accent-primary"
          onChange={(event) => setSplit(event.currentTarget.valueAsNumber)}
        />
        <div
          className="relative cursor-ew-resize touch-pan-y overflow-hidden"
          onPointerDown={drag}
          onPointerMove={drag}
        >
          <Picture picture={view.after} asset={after} alt={gt`${{ page }} after`} />
          <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
            <Picture
              picture={view.before}
              asset={before}
              alt={gt`${{ page }} before`}
              className="w-full"
            />
          </div>
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-primary"
            style={{ left: `${split}%` }}
          />
          {marks ? (
            <Marks
              view={view}
              picture={view.after}
              side="after"
              selected={selected}
              onSelect={onSelect}
            />
          ) : null}
        </div>
      </div>
    );
  }
  const sides = [
    {
      side: "before" as const,
      picture: view.before,
      asset: before,
      label: gt({ context: "picture of a page before the change" })`Before`,
    },
    {
      side: "after" as const,
      picture: view.after,
      asset: after,
      label: gt({ context: "picture of a page after the change" })`After`,
    },
  ].filter(({ picture }) => picture !== null);
  return (
    <div className="flex justify-center gap-2 sm:gap-4">
      {sides.map(({ side, picture, asset, label }) => (
        <figure key={side} className="min-w-0 flex-1" style={{ maxWidth: view.width }}>
          <figcaption className="pb-2 text-xs text-muted-foreground">{label}</figcaption>
          <div className="relative">
            <Picture picture={picture!} asset={asset} alt={`${page} ${label}`} />
            {marks ? (
              <Marks
                view={view}
                picture={picture!}
                side={side}
                selected={selected}
                onSelect={onSelect}
              />
            ) : null}
          </div>
        </figure>
      ))}
    </div>
  );
}

function CommentForm({
  composerDraftTarget,
  view,
  area,
  asset,
  onDone,
}: {
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly view: PageViewChange;
  readonly area: PageChangeArea;
  readonly asset: PictureUrl;
  readonly onDone: (outcome: "added" | "withoutPicture" | null) => void;
}) {
  const gt = useGT();
  const [comment, setComment] = useState("");
  const [adding, setAdding] = useState(false);
  const addPreviewAnnotation = useComposerDraftStore((store) => store.addPreviewAnnotation);
  const addImage = useComposerDraftStore((store) => store.addImage);
  const add = async () => {
    setAdding(true);
    const id = randomUUID();
    const rect = (area.after ?? area.before)!;
    const cut =
      asset._tag === "Success"
        ? await cutPicture(asset.url, rect, view.width).catch(() => null)
        : null;
    if (cut !== null) await readComposerImageBytes(cut.file);
    addPreviewAnnotation(
      composerDraftTarget,
      pageComment({
        id,
        createdAt: new Date().toISOString(),
        view,
        area,
        comment,
        screenshot: cut?.screenshot ?? null,
      }),
    );
    if (cut !== null) {
      addImage(composerDraftTarget, {
        type: "image",
        id,
        name: cut.file.name,
        mimeType: cut.file.type,
        sizeBytes: cut.file.size,
        previewUrl: cut.screenshot.dataUrl,
        file: cut.file,
      });
    }
    onDone(cut === null ? "withoutPicture" : "added");
  };
  const ready = comment.trim() !== "" && !adding;
  return (
    <form
      className="flex shrink-0 items-end gap-2 border-t px-4 py-3 max-sm:flex-col max-sm:items-stretch"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void add();
      }}
    >
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
        {gt`Comment for the agent`}
        <Textarea
          autoFocus
          rows={2}
          value={comment}
          onChange={(event) => setComment(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && ready) {
              event.preventDefault();
              void add();
            }
          }}
        />
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onDone(null)}>
          {gt`Cancel`}
        </Button>
        <Button type="submit" disabled={!ready}>
          {gt`Add to message`}
        </Button>
      </div>
    </form>
  );
}

export default function PageChangesViewer({
  threadRef,
  runId,
  composerDraftTarget,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId | null;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
}) {
  const gt = useGT();
  const { supported, snapshot, error } = usePageChanges(threadRef);
  const [viewId, setViewId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("sides");
  const [marks, setMarks] = useState(true);
  const [selected, setSelected] = useState<PageChangeArea | null>(null);
  const [outcome, setOutcome] = useState<"added" | "withoutPicture" | null>(null);
  const run = snapshot?.runs.find((entry) => runId === null || entry.runId === runId);
  const pages = pagesOf(run?.views ?? []);
  const views = pages.flatMap((entry) => entry.views);
  const view =
    views.find((entry) => entry.id === viewId) ??
    views.find(isChangedView) ??
    views.find((entry) => entry.state !== "same");
  const page = pages.find((entry) => entry.path === view?.path);
  const nameOf = usePageName();
  const before = usePicture(threadRef, view?.before ?? null);
  const after = usePicture(threadRef, view?.after ?? null);

  if (view === undefined || page === undefined) {
    return (
      <div
        className="grid flex-1 place-items-center p-6 text-sm text-muted-foreground"
        role="status"
      >
        {error ??
          (snapshot?.comparing ? (
            gt`Comparing…`
          ) : supported && snapshot === null ? (
            <Spinner />
          ) : run?.reason ? (
            gt`Could not compare: ${{ reason: run.reason }}`
          ) : run === undefined || run.views.length === 0 ? (
            gt`No page compared`
          ) : (
            gt`No visible change`
          ))}
      </div>
    );
  }
  const show = (next: PageViewChange) => {
    setViewId(next.id);
    setSelected(null);
    setOutcome(null);
  };
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : null;
    const target = event.target as HTMLElement;
    if (by === null || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey)
      return;
    // Keys of the open page menu arrive here too, through its portal.
    if (!event.currentTarget.contains(target) || target.closest("input, textarea") !== null) return;
    const next = changedViewFrom(views, view, by);
    if (next === undefined) return;
    event.preventDefault();
    show(next);
  };
  const changed = views.filter(isChangedView);
  const position = changed.indexOf(view) + 1;
  const state = {
    changed: null,
    same: gt`No change`,
    added: gt`New page`,
    removed: gt`Page is gone`,
    unsteady: gt`Looks different on every load`,
    notCompared: gt`Could not compare: ${{ reason: view.reason ?? "" }}`,
  }[view.state];
  const both = view.before !== null && view.after !== null;
  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={step}>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pb-3">
        <PageChoices pages={pages} page={page} view={view} onShow={show} />
        {position > 0 ? (
          <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
            {gt`${{ position }} of ${{ count: changed.length }}`}
          </span>
        ) : null}
        {run?.fromLastCommit ? (
          <span className="text-xs text-muted-foreground">{gt`Compared with the last commit`}</span>
        ) : null}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {both ? (
            <ToggleGroup
              variant="ghost"
              size="segmented"
              aria-label={gt({ context: "how two pictures are shown" })`Layout`}
              value={[mode]}
              onValueChange={([next]) => {
                if (next === "sides" || next === "slider") setMode(next);
              }}
            >
              <ToggleGroupItem value="sides">{gt`Side by side`}</ToggleGroupItem>
              <ToggleGroupItem value="slider">{gt({
                context: "view that slides between two pictures",
              })`Slider`}</ToggleGroupItem>
            </ToggleGroup>
          ) : null}
          {view.areas.length > 0 ? (
            <Button
              type="button"
              size="xs"
              variant={marks ? "secondary" : "ghost"}
              aria-pressed={marks}
              onClick={() => setMarks(!marks)}
            >
              {gt({ context: "toggle, outlines around changed areas" })`Marks`}
            </Button>
          ) : null}
        </div>
      </div>
      {state === null ? null : (
        <p
          role="status"
          className={cn(
            "shrink-0 px-4 pb-3 text-sm",
            view.state === "same" ? "text-muted-foreground" : "text-warning-foreground",
          )}
        >
          {state}
        </p>
      )}
      <div
        role="region"
        aria-label={gt`Pictures`}
        ref={focusPictures}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto px-4 pb-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Comparison
          key={view.id}
          page={nameOf(page)}
          view={view}
          mode={mode}
          marks={marks}
          before={before}
          after={after}
          selected={selected}
          onSelect={(area) => {
            setSelected(area);
            setOutcome(null);
          }}
        />
      </div>
      {selected !== null ? (
        <CommentForm
          key={view.areas.indexOf(selected)}
          composerDraftTarget={composerDraftTarget}
          view={view}
          area={selected}
          asset={selected.after === null ? before : after}
          onDone={(result) => {
            setSelected(null);
            setOutcome(result);
          }}
        />
      ) : outcome !== null ? (
        <p role="status" className="shrink-0 border-t px-4 py-3 text-sm">
          {outcome === "added" ? gt`Added to your message` : gt`Added without the picture`}
        </p>
      ) : null}
    </div>
  );
}
