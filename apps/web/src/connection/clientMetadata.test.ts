import { expect, it } from "vite-plus/test";

import { clientPresentationMetadata } from "./clientMetadata";

it("names the computer that the desktop app runs on", () => {
  const label = (getComputerName?: () => string) =>
    clientPresentationMetadata({
      appVersion: "1.0.0",
      hosted: false,
      identity: { userAgent: "", platform: "", maxTouchPoints: 0 },
      desktopBridge: {
        getClientPlatform: () => "darwin",
        ...(getComputerName === undefined ? {} : { getComputerName }),
      },
    }).label;
  expect(label(() => "Kitchen Mac")).toBe("Fox on Kitchen Mac");
  expect(label(() => "")).toBe("Fox Desktop");
  expect(label()).toBe("Fox Desktop");
});
