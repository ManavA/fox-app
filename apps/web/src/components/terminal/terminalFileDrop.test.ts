import { expect, it } from "vite-plus/test";

import { quoteDroppedPaths } from "./terminalFileDrop";

it("quotes dropped paths so the shell reads each as one plain argument", () => {
  expect(quoteDroppedPaths(["/a/b-1.txt", "/a/it's $(x) é"], "posix")).toBe(
    "/a/b-1.txt '/a/it'\\''s $(x) é' ",
  );
  expect(quoteDroppedPaths(["C:\\a\\b.txt", "C:\\my files", "C:\\it's $(x)"], "windows")).toBe(
    "C:\\a\\b.txt \"C:\\my files\" 'C:\\it''s $(x)' ",
  );
});
