import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import { expect, it } from "vite-plus/test";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { clashRowsByAnchor } from "./orchestration.ts";

it("shows a clash once when only a left-side worker is visible", () => {
  const left = ThreadId.make("left");
  const right = ThreadId.make("right");
  const side = { path: "src/view.tsx", before: "", after: "edit" };
  const clash: CollisionClash = {
    id: "clash",
    kind: "both",
    path: side.path,
    symbol: "view",
    left: { ...side, title: "Left", threadIds: [left] },
    right: { ...side, title: "Right", threadIds: [right] },
  };
  const row = (id: string, childThreadId: ThreadId) => ({
    id,
    items: [{ item: { type: "subagent", childThreadId } } as OrchestrationV2ProjectedTurnItem],
  });
  const leftRow = row("visible-left", left);
  const rightRow = row("visible-right", right);
  expect(clashRowsByAnchor([clash], [leftRow])).toEqual(new Map([["visible-left", [clash]]]));
  expect(clashRowsByAnchor([clash], [rightRow, leftRow])).toEqual(
    new Map([["visible-left", [clash]]]),
  );
  expect(clashRowsByAnchor([clash], [])).toEqual(new Map([[null, [clash]]]));
});
