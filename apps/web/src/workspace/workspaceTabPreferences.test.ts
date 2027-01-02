import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isWorkspaceTargetMuted,
  setLocalMute,
  shareLocalMutes,
  WORKSPACE_MUTED_KEY,
  workspaceTargetKey,
  workspaceTargetKeys,
} from "./workspaceTabPreferences";
import { readLocalStorageValue } from "../hooks/useLocalStorage";

const environmentId = EnvironmentId.make("local");
const parent = ThreadId.make("parent");
const child = ThreadId.make("child");
const other = ThreadId.make("other");
const ref = (threadId: ThreadId) => ({ environmentId, threadId });

it("inherits a chat mute across terminals and subagents", () => {
  const muted = [workspaceTargetKey(ref(parent))];
  const threadOf = (id: ThreadId) =>
    id === child
      ? {
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent" as const,
          },
        }
      : undefined;
  expect(isWorkspaceTargetMuted(muted, ref(parent), undefined, threadOf)).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(parent), "terminal", threadOf)).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(child), undefined, threadOf)).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(child), "terminal", threadOf)).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(other), "terminal", threadOf)).toBe(false);
});

it("limits a terminal mute to that terminal", () => {
  const muted = [workspaceTargetKey(ref(parent), "one")];
  expect(isWorkspaceTargetMuted(muted, ref(parent), "one")).toBe(true);
  expect(isWorkspaceTargetMuted(muted, ref(parent), "two")).toBe(false);
  expect(isWorkspaceTargetMuted(muted, ref(parent))).toBe(false);
});

it("moves a mute of this browser to the chat's computer once, and keeps a terminal's here", () => {
  const terminal = workspaceTargetKey(ref(parent), "one");
  setLocalMute(terminal, true);
  setLocalMute(workspaceTargetKey(ref(parent)), true);
  const mute = vi.fn();
  shareLocalMutes(environmentId, [{ id: parent }, { id: other }], mute);
  expect(mute).toHaveBeenCalledExactlyOnceWith(parent);
  shareLocalMutes(environmentId, [{ id: parent, muted: true }], mute);
  expect(mute).toHaveBeenCalledOnce();
  expect(readLocalStorageValue(WORKSPACE_MUTED_KEY, [], workspaceTargetKeys)).toEqual([terminal]);
});
