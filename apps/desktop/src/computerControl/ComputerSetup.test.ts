import { expect, it } from "@effect/vitest";

import { appBundlePath, foxLocation, isManaged, otherCopies } from "./ComputerSetup.ts";

const at = (bundle: string, change: { inApplications?: boolean; writable?: boolean } = {}) =>
  foxLocation({ bundle, inApplications: false, writable: true, ...change });

it("finds the places from which macOS forgets a permission", () => {
  expect(at("/Applications/Fox.app", { inApplications: true })).toBe("applications");
  expect(at("/Volumes/Fox 1.0/Fox.app", { writable: false })).toBe("disk-image");
  expect(at("/Volumes/Work drive/Fox.app")).toBe("elsewhere");
  expect(at("/private/var/folders/x/T/AppTranslocation/ABC/d/Fox.app", { writable: false })).toBe(
    "temporary",
  );
  expect(at("/Users/sam/Downloads/Fox.app")).toBe("downloads");
  expect(at("/Users/sam/Tools/Fox.app")).toBe("elsewhere");
});

it("lists other copies but not the one that runs", () => {
  const found = "/Applications/Fox.app\n/Users/sam/Downloads/Fox.app\n\n";
  expect(otherCopies(found, "/Applications/Fox.app")).toEqual(["/Users/sam/Downloads/Fox.app"]);
  expect(otherCopies("", "/Applications/Fox.app")).toEqual([]);
});

it("reads whether an organization manages the Mac", () => {
  expect(isManaged("Enrolled via DEP: No\nMDM enrollment: Yes (User Approved)\n")).toBe(true);
  expect(isManaged("Enrolled via DEP: No\nMDM enrollment: No\n")).toBe(false);
  expect(isManaged("")).toBe(false);
});

it("finds the app that holds the program", () => {
  expect(appBundlePath("/Applications/Fox.app/Contents/MacOS/Fox")).toBe("/Applications/Fox.app");
  expect(appBundlePath("/usr/bin/fox-app")).toBeUndefined();
});
