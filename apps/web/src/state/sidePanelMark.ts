const states = new Map<HTMLElement, "open" | "maximized">();

/** Marks the page while a side panel is open, so notifications can keep clear of it. */
export function markSidePanel(host: HTMLElement, state: "open" | "maximized" | undefined) {
  if (state === undefined) return;
  const root = host.ownerDocument.documentElement;
  const update = () => {
    const here = [...states].filter(([element]) => element.ownerDocument === host.ownerDocument);
    const last = here.at(-1)?.[1];
    if (last === undefined) delete root.dataset.sidePanel;
    else root.dataset.sidePanel = last;
  };
  states.set(host, state);
  update();
  return () => {
    states.delete(host);
    update();
  };
}
