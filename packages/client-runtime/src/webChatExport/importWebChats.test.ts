import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WebChat } from "@t3tools/contracts/agentSessions";
import { expect, it } from "vite-plus/test";

import { earlierImportProjects, importWebChats } from "./importWebChats.ts";
import { readWebChatExport } from "./webChatExport.ts";

const claude = (uuid: string, project?: string) => ({
  uuid,
  name: uuid,
  created_at: "2025-03-01T10:00:00Z",
  updated_at: "2025-03-01T10:00:00Z",
  ...(project === undefined ? {} : { project_uuid: project }),
  chat_messages: [{ sender: "human", text: "Hello", created_at: "2025-03-01T10:00:00Z" }],
});

const readExport = (chats: ReadonlyArray<unknown>) =>
  readWebChatExport([new File([JSON.stringify(chats)], "conversations.json")]);

it("keeps the export's projects apart and leaves known chats where they are", async () => {
  const source = await readExport([
    claude("a", "garden"),
    claude("b", "garden"),
    claude("c"),
    claude("known"),
  ]);
  const existing = new Map([["claude:known", ProjectId.make("old")]]);
  expect(earlierImportProjects(source.chats, existing)).toEqual(new Map([[null, "old"]]));

  const asked: Array<string | null> = [];
  const sent: Array<[string, ReadonlyArray<string>]> = [];
  const totals = await importWebChats({
    source,
    picked: new Set(source.chats.map(({ key }) => key)),
    existing,
    separateProjects: true,
    projectFor: async (projectKey) => {
      asked.push(projectKey);
      return ProjectId.make(`new-${projectKey}`);
    },
    send: async (projectId, chats) => {
      sent.push([projectId, chats.map(({ id }) => id)]);
      return { importedCount: chats.length, existingCount: 0, skippedCount: 0 };
    },
    onProgress: () => {},
    signal: new AbortController().signal,
  });
  expect(asked).toEqual(["garden", null]);
  expect(sent).toEqual([
    ["new-garden", ["a", "b"]],
    ["new-null", ["c"]],
    ["old", ["known"]],
  ]);
  expect(totals).toMatchObject({ done: 4, total: 4, importedCount: 4 });
});

it("sends at most 50 chats at a time and stops between batches", async () => {
  const source = await readExport(Array.from({ length: 120 }, (_, index) => claude(`c${index}`)));
  const controller = new AbortController();
  const sizes: Array<number> = [];
  const run = importWebChats({
    source,
    picked: new Set(source.chats.map(({ key }) => key)),
    existing: new Map(),
    separateProjects: false,
    projectFor: async () => ProjectId.make("project"),
    send: async (_projectId, chats: ReadonlyArray<WebChat>) => {
      sizes.push(chats.length);
      if (sizes.length === 2) controller.abort();
      return { importedCount: chats.length, existingCount: 0, skippedCount: 0 };
    },
    onProgress: () => {},
    signal: controller.signal,
  });
  await expect(run).rejects.toThrow();
  expect(sizes).toEqual([50, 50]);
});
