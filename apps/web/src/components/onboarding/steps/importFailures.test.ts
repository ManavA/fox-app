import { expect, it } from "vite-plus/test";

import { importFailures } from "./importFailures";

it("joins projects that failed for one reason and keeps other reasons apart", () => {
  const failed = (title: string, cause: unknown, created?: boolean) => ({
    title,
    cause,
    importedCount: 0,
    skippedCount: 0,
    failed: true,
    ...(created ? { created } : {}),
  });
  const text = (cause: unknown) => (cause instanceof Error ? cause.message : null);
  expect(
    importFailures(
      [
        failed("shop", new Error("Folder not found.")),
        failed("blog", new Error("Folder not found.")),
        failed("docs", new Error("History is unreadable."), true),
        failed("site", null),
      ],
      text,
    ),
  ).toEqual([
    { projects: "shop, blog", chatsOnly: false, reason: "Folder not found." },
    { projects: "docs", chatsOnly: true, reason: "History is unreadable." },
    { projects: "site", chatsOnly: false, reason: null },
  ]);
});
