import { expect, it } from "vite-plus/test";

import { layoutPanes } from "../../panes/paneTree";
import { terminalPaneLayout, withTerminalPaneLayout } from "./terminalPanes";

it("opens a layout from before splits could nest as it was, whatever its size", () => {
  const terminalIds = ["a", "b", "c", "d", "e"];
  const stacked = terminalPaneLayout({ terminalIds, splitDirection: "vertical" });
  const { panes } = layoutPanes(stacked.root);
  expect([...panes.keys()]).toEqual(terminalIds);
  for (const { width, height } of panes.values()) {
    expect(width).toBe(1);
    expect(height).toBeCloseTo(0.2);
  }
  expect(layoutPanes(terminalPaneLayout({ terminalIds: ["a", "b"] }).root).panes.get("b")).toEqual({
    x: 0.5,
    y: 0,
    width: 0.5,
    height: 1,
  });

  const saved = withTerminalPaneLayout(
    { id: "group", terminalIds, splitDirection: "vertical" },
    stacked,
  );
  expect(saved).toEqual({ id: "group", terminalIds, layout: stacked.root });
});

it("shows every terminal of a damaged or outdated layout", () => {
  const damaged = JSON.parse('{ "direction": "sideways", "first": "a" }');
  const shown = (layout: never) => [
    ...layoutPanes(terminalPaneLayout({ terminalIds: ["a", "b"], layout }).root).panes.keys(),
  ];
  expect(shown(damaged as never)).toEqual(["a", "b"]);
  expect(shown("gone" as never)).toEqual(["a", "b"]);
});
