import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { terminalHostUse } from "./terminalHostUse";

const use = (...support: Parameters<typeof terminalHostUse>[0][number]["support"][]) => {
  const { reason, ...rest } = terminalHostUse(
    support.map((support, index) => ({ label: `Computer ${index + 1}`, support })),
  );
  return { ...rest, reason: reason && mSource(reason) };
};

it("can be used where one machine can, and names the others", () => {
  expect(use("available")).toEqual({ canUse: true, without: [], reason: undefined });
  expect(use("available", "windows", undefined)).toEqual({
    canUse: true,
    without: ["Computer 2", "Computer 3"],
    reason: undefined,
  });
});

it("says why no machine can", () => {
  expect(use("windows", "windows").reason).toBe("Not available on Windows.");
  expect(use("old-linux").reason).toBe("Needs Linux 6.5 or later.");
  expect(use("restricted").reason).toMatch(/Fox itself runs restricted/);
  expect(use("missing").reason).toMatch(/does not include the program/);
  expect(use(undefined).reason).toBe("Update Fox on this computer to use this.");
  expect(use("windows", "old-linux").reason).toBe("Not available on the selected computers.");
  expect(use()).toEqual({ canUse: false, without: [], reason: undefined });
});
