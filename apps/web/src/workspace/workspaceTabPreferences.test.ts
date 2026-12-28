import { expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isWorkspaceTargetMuted, workspaceTargetKey } from "./workspaceTabPreferences";

const environmentId = EnvironmentId.make("local");
const parent = ThreadId.make("parent");
const child = ThreadId.make("child");
const other = ThreadId.make("other");
const ref = (threadId: ThreadId) => ({ environmentId, threadId });

it("inherits a chat mute across terminals and subagents", () => {
  const muted = [workspaceTargetKey(ref(parent))];
  const parentOf = (id: ThreadId) => (id === child ? parent : undefined);
  expect(isWorkspaceTargetMuted(muted, ref(parent), undefined, parentOf)).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(parent), "terminal", parentOf)).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(child), undefined, parentOf)).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(child), "terminal", parentOf)).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(other), "terminal", parentOf)).toBe(false);
});

it("limits a terminal mute to that terminal", () => {
  const muted = [workspaceTargetKey(ref(parent), "one")];
  expect(isWorkspaceTargetMuted(muted, ref(parent), "one")).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(parent), "two")).toBe(false);
  expect(isWorkspaceTargetMuted(muted, ref(parent))).toBe(false);
});
