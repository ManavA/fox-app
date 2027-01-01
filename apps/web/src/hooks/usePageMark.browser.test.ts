import { expect, it } from "vite-plus/test";

import indexCss from "../index.css?raw";
import terminalLookCss from "../terminalLook.css?raw";
import { addPageMark } from "./usePageMark";

it("keeps a mark until its last holder leaves", () => {
  const root = document.createElement("div");
  const first = addPageMark(root, "panel-open");
  const second = addPageMark(root, "panel-open");
  const other = addPageMark(root, "panel-maximized");
  expect(root.dataset.pageMarks).toBe("panel-open panel-maximized");
  first();
  expect(root.dataset.pageMarks).toBe("panel-open panel-maximized");
  second();
  expect(root.dataset.pageMarks).toBe("panel-maximized");
  other();
  expect(root.dataset.pageMarks).toBeUndefined();
});

it("anchors no :has() rule at the page root, where each new row would restyle the page", () => {
  for (const css of [indexCss, terminalLookCss])
    expect(
      css.match(/(?::root|\bhtml|\bbody)(?:\[[^\]]*\]|\.[\w-]+|:not\([^)]*\))*:has\(/g),
    ).toBeNull();
});
