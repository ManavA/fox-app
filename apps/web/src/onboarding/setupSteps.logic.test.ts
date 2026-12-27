import { describe, expect, it } from "vite-plus/test";

import { applicableSetupSteps, resolveSetupStep } from "./setupSteps.logic";

describe("resolveSetupStep", () => {
  const without = applicableSetupSteps({ computer: false, phone: false });

  it("returns to the saved step, and starts at the welcome without one", () => {
    expect(resolveSetupStep(without, "work")).toBe("work");
    expect(resolveSetupStep(without, null)).toBe("welcome");
  });

  it("goes on after a saved step that this computer no longer offers", () => {
    expect(resolveSetupStep(without, "computer")).toBe("work");
    expect(resolveSetupStep(without, "phone")).toBe("ready");
  });
});
