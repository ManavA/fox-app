export type AttentionAlertKind = "needs-you" | "failed" | "done";

interface AttentionAlert {
  readonly key: string;
  readonly kind: AttentionAlertKind;
}

const urgency = { "needs-you": 0, failed: 1, done: 2 } satisfies Record<AttentionAlertKind, number>;

export function createAttentionAlerts(deliver: (alerts: readonly AttentionAlert[]) => void) {
  const pending = new Map<string, { alert: AttentionAlert; eligible: () => boolean }>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    pending.clear();
  };

  return {
    add(key: string, kind: AttentionAlertKind, eligible: () => boolean) {
      pending.set(key, { alert: { key, kind }, eligible });
      // oxlint-disable-next-line effecttsgo/global-timers -- The browser coordinator owns this batch and cancels it on disposal.
      timer ??= setTimeout(() => {
        const alerts = Array.from(pending.values())
          .filter(({ eligible }) => eligible())
          .map(({ alert }) => alert)
          .sort((a, b) => urgency[a.kind] - urgency[b.kind]);
        clear();
        if (alerts.length > 0) deliver(alerts);
      }, 2_000);
    },
    remove(key: string) {
      pending.delete(key);
    },
    clear,
  };
}
