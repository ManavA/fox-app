import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { deriveTurnProofs } from "@t3tools/client-runtime/state/turn-proof";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import {
  previewThreadRefsAtom,
  readThreadPreviewState,
  useActivePreviewSessions,
} from "../../previewStateStore";
import {
  readThreadShell,
  useThreadCheckpointSummaries,
  useVisibleThreadShells,
} from "../../state/entities";
import { previewBridge } from "../preview/previewBridge";
import { loadProofImage, saveProofImage } from "./proofImages";

const MAX_IMAGE_BYTES = 512 * 1024;
const proofKey = (ref: ScopedThreadRef, runId: RunId) =>
  JSON.stringify([scopedThreadKey(ref), runId]);
const useLatestProofImage = create<{ readonly key: string; readonly blob: Blob } | null>(
  () => null,
);

export function useProofScreenshot(ref: ScopedThreadRef, runId: RunId) {
  const key = proofKey(ref, runId);
  const newest = useLatestProofImage((image) => (image?.key === key ? image.blob : undefined));
  const [image, setImage] = useState<{ readonly key: string; readonly url: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the stored preview and releases the image URL when its detail closes
  useEffect(() => {
    if (previewBridge === null) return;
    let url: string | undefined;
    let cancelled = false;
    void (newest === undefined ? loadProofImage(key) : Promise.resolve(newest))
      .then((blob) => {
        if (blob === undefined || cancelled) return;
        url = URL.createObjectURL(blob);
        setImage({ key, url });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, [key, newest]);
  return image?.key === key ? image.url : undefined;
}

export function ProofCaptureHost() {
  return previewBridge?.captureProofImage === undefined ? null : <OpenPreviewCaptures />;
}

function OpenPreviewCaptures() {
  const refs = useAtomValue(previewThreadRefsAtom);
  const previews = useActivePreviewSessions();
  const threads = useVisibleThreadShells();
  const tabs = new Map<string, ScopedThreadRef>();
  for (const [key, state] of Object.entries(previews)) {
    const ref = refs.get(key);
    const tabId = state.activeTabId;
    if (
      ref !== undefined &&
      tabId !== null &&
      state.desktopByTabId[tabId]?.hasWebContents === true &&
      state.sessions[tabId]?.profileId !== INCOGNITO_BROWSER_PROFILE_ID
    ) {
      tabs.set(previewRuntimeTabId(ref, state.serverEpoch, tabId), ref);
    }
  }
  if (tabs.size === 0) return null;
  const byThread = new Map([...tabs].map(([tabId, ref]) => [scopedThreadKey(ref), { ref, tabId }]));
  const byCheckout = new Map<string, { ref: ScopedThreadRef; tabId: string }>();
  for (const thread of threads) {
    const preview = byThread.get(
      scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    if (preview !== undefined) {
      byCheckout.set(
        JSON.stringify([thread.environmentId, thread.projectId, thread.worktreePath]),
        preview,
      );
    }
  }
  return threads.map((thread) => {
    const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
    const key = scopedThreadKey(threadRef);
    const target =
      byThread.get(key) ??
      byCheckout.get(JSON.stringify([thread.environmentId, thread.projectId, thread.worktreePath]));
    const run = thread.latestRun;
    if (
      target === undefined ||
      run == null ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null
    )
      return null;
    return (
      <WatchTurn
        key={key}
        threadRef={threadRef}
        runId={run.runId}
        ended={run.completedAt !== null}
        target={target}
      />
    );
  });
}

function WatchTurn({
  threadRef,
  runId,
  ended,
  target,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
  readonly ended: boolean;
  readonly target: { readonly ref: ScopedThreadRef; readonly tabId: string };
}) {
  const { tabId } = target;
  const [observed, setObserved] = useState({ runId, ended, tabId, capture: false });
  if (observed.runId !== runId || observed.ended !== ended || observed.tabId !== tabId) {
    setObserved({
      runId,
      ended,
      tabId,
      capture: ended && observed.tabId === tabId,
    });
    return null;
  }
  if (!observed.capture) return null;
  return <CaptureFinishedTurn key={runId} threadRef={threadRef} runId={runId} target={target} />;
}

const attempted = new Set<string>();

function CaptureFinishedTurn({
  threadRef,
  runId,
  target,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
  readonly target: { readonly ref: ScopedThreadRef; readonly tabId: string };
}) {
  const summaries = useThreadCheckpointSummaries(threadRef);
  const visual = deriveTurnProofs(summaries, [], { onlyRunId: runId }).get(runId)?.visual === true;
  const key = proofKey(threadRef, runId);
  const { environmentId, threadId } = threadRef;
  const { tabId } = target;
  const { environmentId: previewEnvironmentId, threadId: previewThreadId } = target.ref;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- captures one existing native preview after the final checkpoint
  useEffect(() => {
    if (!visual || previewBridge?.captureProofImage === undefined || attempted.has(key)) return;
    const shell = readThreadShell({ environmentId, threadId });
    if (shell?.latestRun?.runId !== runId || shell.latestRun.completedAt === null) return;
    const previewRef = { environmentId: previewEnvironmentId, threadId: previewThreadId };
    const state = readThreadPreviewState(previewRef);
    const active = state.activeTabId;
    if (
      active === null ||
      state.desktopByTabId[active]?.hasWebContents !== true ||
      state.sessions[active]?.profileId === INCOGNITO_BROWSER_PROFILE_ID ||
      previewRuntimeTabId(previewRef, state.serverEpoch, active) !== tabId
    )
      return;
    if (attempted.size >= 256) {
      const oldest = attempted.values().next();
      if (!oldest.done) attempted.delete(oldest.value);
    }
    attempted.add(key);
    void previewBridge
      .captureProofImage(tabId)
      .then(async (bytes) => {
        if (
          bytes === null ||
          bytes.byteLength > MAX_IMAGE_BYTES ||
          readThreadShell({ environmentId, threadId })?.latestRun?.runId !== runId
        )
          return;
        const blob = new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
        await saveProofImage(key, blob).catch(() => undefined);
        useLatestProofImage.setState({ key, blob }, true);
      })
      .catch(() => undefined);
  }, [visual, key, environmentId, threadId, runId, tabId, previewEnvironmentId, previewThreadId]);
  return null;
}
