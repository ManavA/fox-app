import { expect, it } from "vite-plus/test";

import { setupKeyAction } from "./setupSteps.logic";

it("acts once for a key that is held down", () => {
  const key = (repeat: boolean) => ({
    key: "Enter",
    repeat,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  });
  expect(setupKeyAction(key(false), null)).toBe("main");
  expect(setupKeyAction(key(true), null)).toBeNull();
});
