import { describe, expect, it } from "vite-plus/test";
import { visibleWorkBlockSteps } from "./workBlocks.ts";

describe("conversation work blocks", () => {
  const steps = Array.from({ length: 20 }, (_, index) => ({ index, failed: index === 4 }));
  const visible = (detail: "brief" | "normal" | "everything", running = false, toggled = false) =>
    visibleWorkBlockSteps(steps, { detail, running, toggled }, (step) => step.failed).map(
      (step) => step.index,
    );

  it("keeps the last two steps and every failure in long finished blocks", () => {
    expect(visible("normal")).toEqual([4, 18, 19]);
    expect(
      visibleWorkBlockSteps(
        steps.slice(0, 5),
        {
          detail: "normal",
          running: false,
          toggled: false,
        },
        (step) => step.failed,
      ),
    ).toEqual(steps.slice(0, 5));
  });

  it("keeps live work and Everything open, and shows only failures in Brief", () => {
    expect(visible("normal", true)).toHaveLength(20);
    expect(visible("everything")).toHaveLength(20);
    expect(visible("brief")).toEqual([4]);
  });

  it("honors manual opening and closing", () => {
    expect(visible("normal", false, true)).toHaveLength(20);
    expect(visible("brief", false, true)).toHaveLength(20);
    expect(visible("everything", false, true)).toEqual([4]);
    expect(
      visibleWorkBlockSteps(
        steps.slice(0, 5),
        {
          detail: "normal",
          running: false,
          toggled: true,
        },
        (step) => step.failed,
      ),
    ).toEqual([steps[4]]);
  });
});
