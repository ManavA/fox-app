import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createAttentionAlerts } from "./attentionAlerts.ts";

describe("attention alerts", () => {
  afterEach(() => vi.useRealTimers());

  it("groups alerts and keeps the most urgent chat first", () => {
    vi.useFakeTimers();
    const deliver = vi.fn();
    const alerts = createAttentionAlerts(deliver);
    alerts.add("done", "done", () => true);
    alerts.add("waiting", "needs-you", () => true);
    alerts.add("failed", "failed", () => true);
    expect(deliver).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(deliver).toHaveBeenCalledExactlyOnceWith([
      { key: "waiting", kind: "needs-you" },
      { key: "failed", kind: "failed" },
      { key: "done", kind: "done" },
    ]);
  });

  it("drops watched and answered requests before delivery", () => {
    vi.useFakeTimers();
    const deliver = vi.fn();
    const alerts = createAttentionAlerts(deliver);
    let watching = false;
    alerts.add("watched", "needs-you", () => !watching);
    alerts.add("answered", "needs-you", () => true);
    watching = true;
    alerts.remove("answered");
    vi.advanceTimersByTime(2_000);
    expect(deliver).not.toHaveBeenCalled();
  });
});
