import { expect, it } from "vite-plus/test";

import { cloneName } from "./cloneName";

it.each([
  ["https://person:secret@example.com/owner/repo.git", "owner/repo"],
  ["https://secret@example.com/group/owner/repo?token=secret#x", "owner/repo"],
  ["git@example.com:owner/repo.git", "owner/repo"],
  ["ssh://git@example.com:22/owner/repo.git/", "owner/repo"],
  ["secret@example.com/repo", "example.com/repo"],
  ["owner/repo", "owner/repo"],
  ["/work/private/repo", "repo"],
  ["file:///work/private/repo.git", "repo"],
  ["C:\\work\\repo", "repo"],
])("names %s without its login", (address, name) => {
  expect(cloneName(address)).toBe(name);
});
