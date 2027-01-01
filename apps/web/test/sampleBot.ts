import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Bot } from "@t3tools/contracts/bots";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { ENVIRONMENT_ID, PROJECT_ID } from "./fakeEnvironment";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";

export const sampleBot = (change: Partial<Bot> = {}): Bot => ({
  botId: "bot:morning",
  kind: "own",
  name: "Morning summary",
  icon: "sun",
  role: "Be short.",
  agent: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
  mode: "approval-required",
  projectId: PROJECT_ID,
  runsPerDay: 4,
  minutesPerRun: 30,
  notes: "Shop ships on Mondays.",
  homeThreadId: ThreadId.make("home"),
  state: "on",
  version: 3,
  routines: [
    {
      taskId: ScheduledTaskId.make("task"),
      title: "What changed",
      prompt: "Say what changed.",
      when: { type: "time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      enabled: true,
      threadId: null,
      nextRunAt: null,
      lastRunAt: null,
      lastRunFailed: false,
      last: { kind: "bot_limit", at: "2026-12-31T10:00:00.000Z", detail: null },
    },
  ],
  recentNotes: [
    {
      noteId: 7,
      threadId: ThreadId.make("home"),
      text: "The price list is in docs.",
      at: "2026-12-31T09:00:00.000Z",
    },
  ],
  runsToday: 4,
  usage: { runs: 9, minutes: 41, tokens: 120_000, tokensPartial: true, costUsd: null },
  ...change,
});

const DRAFT = DraftId.make("new-chat");
export const newChatPath = `/draft/${DRAFT}`;
export const startNewChat = (prompt: string, pictures: ReadonlyArray<string> = []) => {
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), DRAFT, {
    threadId: ThreadId.make("new-chat"),
    envMode: "local",
    workspaceExplicit: true,
  });
  drafts.setPrompt(DRAFT, prompt);
  for (const name of pictures) {
    const file = new File(["picture"], name, { type: "image/png" });
    drafts.addImage(DRAFT, {
      type: "image",
      id: name,
      name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: URL.createObjectURL(file),
      file,
    } as never);
  }
};
type Target = Parameters<ReturnType<typeof useComposerDraftStore.getState>["getComposerDraft"]>[0];
export const promptOf = (target: Target) =>
  useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
export const picturesOf = (target: Target) =>
  useComposerDraftStore
    .getState()
    .getComposerDraft(target)
    ?.images.map(({ name }) => name);
