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

it("tells the way of each list from macOS 27.3", () => {
  const setup = (systemVersion: string) =>
    macPermissionCardSetup({
      subject: "/Applications/Fox.app",
      appId: "com.example.fox",
      appName: "Fox",
      icon: "",
      systemVersion,
      states: {
        accessibility: "unknown",
        "screen-recording": "unknown",
        "full-disk-access": "unknown",
        notifications: "unknown",
        microphone: "unknown",
      },
      start: null,
    });
  const own = (id: string) => setup("27.3.1").rows.find((row) => row.id === id);
  expect(own("full-disk-access")?.text?.plus).toContain("Turn On Full Disk Access");
  // Its address opens only the overview, and a sheet comes after the +.
  expect(own("full-disk-access")).toMatchObject({
    titles: ["Full Disk Access"],
    path: "Privacy & Security > Full Disk Access",
    text: { choose: expect.stringContaining("Open “Full Disk Access” in the list") },
  });
  expect(own("accessibility")?.text?.choose).toBeUndefined();
  expect(own("accessibility")?.text?.plus).toContain("Recently Requested");
  expect(own("accessibility")?.text?.bypass).toBe("Press “Override System Protections”");
  expect(own("full-disk-access")?.text?.bypass).toBe("Press “Bypass System Protections”");
  for (const id of ["accessibility", "full-disk-access"]) {
    expect(Object.values(own(id)?.text ?? {}).join()).not.toContain("switch");
    expect(own(id)?.listed).toBeUndefined();
  }
  expect(own("screen-recording")).toMatchObject({ listed: true });
  expect(own("screen-recording")?.text?.switch).toContain("switch");
  expect(own("microphone")?.text).toBeUndefined();
  expect(setup("27.2").rows.every((row) => row.text === undefined)).toBe(true);
});
