import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import {
  previewNavStatus,
  readThreadPreviewState,
  useThreadPreviewState,
} from "../../previewStateStore";
import { readThreadShell } from "../../state/entities";
import { previewBridge } from "../preview/previewBridge";
import { loadProofImage, saveProofImage } from "./proofImages";

const MAX_IMAGE_BYTES = 512 * 1024;
const proofKey = (ref: ScopedThreadRef, runId: RunId) =>
  JSON.stringify([1, scopedThreadKey(ref), runId]);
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

function captureTarget(ref: ScopedThreadRef, state: ReturnType<typeof readThreadPreviewState>) {
  const active = state.activeTabId;
  if (active === null) return undefined;
  const session = state.sessions[active];
  const desktop = state.desktopByTabId[active];
  if (
    session?.threadId !== ref.threadId ||
    session.profileId === INCOGNITO_BROWSER_PROFILE_ID ||
    desktop?.hasWebContents !== true
  )
    return undefined;
  const status = previewNavStatus(session, desktop);
  if (status._tag !== "Success") return undefined;
  const url = URL.parse(status.url);
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) return undefined;
  return { tabId: previewRuntimeTabId(ref, state.serverEpoch, active), origin: url.origin };
}

export function useProofCapture(ref: ScopedThreadRef, runId: RunId, eligible: boolean) {
  const state = useThreadPreviewState(eligible ? ref : null);
  const target = captureTarget(ref, state);
  const key = proofKey(ref, runId);
  const existing = useLatestProofImage((image) => image?.key === key);
  const [capturing, setCapturing] = useState(false);
  if (target === undefined || previewBridge?.captureProofImage === undefined || existing)
    return undefined;
  const { captureProofImage } = previewBridge;
  const stillCurrent = () => {
    const run = readThreadShell(ref)?.latestRun;
    const current = captureTarget(ref, readThreadPreviewState(ref));
    return (
      run?.runId === runId &&
      run.completedAt !== null &&
      current?.tabId === target.tabId &&
      current.origin === target.origin
    );
  };
  return {
    capturing,
    async capture() {
      if (capturing || !stillCurrent()) return;
      setCapturing(true);
      const bytes = await captureProofImage(target.tabId, target.origin).catch(() => null);
      if (bytes !== null && bytes.byteLength <= MAX_IMAGE_BYTES && stillCurrent()) {
        const blob = new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
        await saveProofImage(key, blob).catch(() => undefined);
        useLatestProofImage.setState({ key, blob }, true);
      }
      setCapturing(false);
    },
  };
}
