import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import { mSource } from "gt-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../components/ui/toast";
import {
  releaseThreadUndoShortcut,
  showThreadUndoNotice,
  threadUndoClaimsShortcut,
  threadUndoNoticeSummary,
  useThreadUndoNotice,
} from "./showThreadUndoNotice";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";

vi.mock("../lib/announce", () => ({ announce: vi.fn(), cancelAnnouncement: vi.fn() }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup() {
  const add = vi.spyOn(toastManager, "add").mockReturnValue("error-toast");
  const undo = vi.fn(async () => AsyncResult.success(undefined));
  const claim = ThreadUndo.begin("pin", "env/thread");
  const options = { action: "Unpinned" as const, failureTitle: "Restore failed", undo, claim };
  return { add, undo, claim, options };
}

function notice() {
  const value = useThreadUndoNotice.getState().notice;
  if (!value) throw new Error("Undo notice is missing");
  return value;
}

describe("thread undo notice", () => {
  it("drops invalidated claims immediately and rejects a captured stale undo", async () => {
    const { undo, options } = setup();
    showThreadUndoNotice(options);
    const stale = notice();
    ThreadUndo.invalidate("pin", "env/thread");
    expect(useThreadUndoNotice.getState().notice).toBeNull();
    showThreadUndoNotice({ ...options, claim: ThreadUndo.begin("pin", "env/thread") });
    await stale.undo();
    expect(undo).not.toHaveBeenCalled();
    await notice().undo();
    expect(undo).toHaveBeenCalledOnce();
  });

  it("names the one chat and until when it is away, and counts several", () => {
    const { options, claim } = setup();
    const summary = () => threadUndoNoticeSummary(notice(), mSource);
    showThreadUndoNotice({ ...options, name: "Fix login" });
    expect(summary()).toBe("Unpinned Fix login");
    showThreadUndoNotice({
      ...options,
      action: "Snoozed",
      name: "Fix login",
      snoozedUntil: INDEFINITE_SNOOZE_UNTIL,
      claim,
    });
    expect(summary()).toBe("Snoozed Fix login");
    const until = "2099-01-02T10:00:00.000Z";
    expect(
      threadUndoNoticeSummary(
        { action: "Snoozed", count: 1, name: "A", snoozedUntil: until },
        mSource,
      ),
    ).toMatch(/^Snoozed A until .*\d/u);
    expect(threadUndoNoticeSummary({ action: "Settled", count: 2, name: "A" }, mSource)).toBe(
      "2 chats are done",
    );
  });

  it("claims mod+z from text fields until the user types, then again for a new notice", () => {
    const { options } = setup();
    expect(threadUndoClaimsShortcut()).toBe(false);
    showThreadUndoNotice(options);
    expect(threadUndoClaimsShortcut()).toBe(true);
    releaseThreadUndoShortcut();
    expect(threadUndoClaimsShortcut()).toBe(false);
    showThreadUndoNotice({ ...options, claim: ThreadUndo.begin("pin", "env/next") });
    expect(threadUndoClaimsShortcut()).toBe(true);
  });
});
