interface AttentionTrayIcon {
  readonly destroy: () => void;
  readonly update: (count: number) => void;
}

export function createAttentionTray(create: () => AttentionTrayIcon) {
  let icon: AttentionTrayIcon | null = null;
  let count = 0;
  return {
    configure(enabled: boolean) {
      if (enabled && icon === null) {
        icon = create();
        icon.update(count);
      } else if (!enabled && icon !== null) {
        const previous = icon;
        icon = null;
        previous.destroy();
      }
    },
    setCount(next: number) {
      if (next === count) return;
      count = next;
      icon?.update(count);
    },
  };
}
