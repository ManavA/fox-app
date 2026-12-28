import { expect, it } from "vite-plus/test";

// The helper's own test reads the same file, so both sides keep to it.
import cardSetup from "../../../../native/computer-control/src/card/setup.json" with { type: "json" };
import { macPermissionCardSetup } from "./MacPermission.ts";

it("writes what the native permission card reads", () => {
  expect(
    macPermissionCardSetup({
      subject: "/Applications/Fox.app",
      appId: "com.example.fox",
      appName: "Fox",
      icon: "",
      systemVersion: "27.2",
      states: {
        accessibility: "unknown",
        "screen-recording": "granted",
        "full-disk-access": "unknown",
        notifications: "refused",
        microphone: "unknown",
      },
      start: "accessibility",
    }),
  ).toEqual(cardSetup);
});
