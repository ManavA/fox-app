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

const result = (importedCount: number) => ({
  importedCount,
  newerCount: 0,
  updatedCount: 0,
  existingCount: 0,
  skippedCount: 0,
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
      return { projectId: ProjectId.make(`new-${projectKey}`), created: true };
    },
    send: async (projectId, chats) => {
      sent.push([projectId, chats.map(({ id }) => id)]);
      return result(chats.length);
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
    projectFor: async () => ({ projectId: ProjectId.make("project"), created: true }),
    send: async (_projectId, chats: ReadonlyArray<WebChat>) => {
      sizes.push(chats.length);
      if (sizes.length === 2) controller.abort();
      return result(chats.length);
    },
    onProgress: () => {},
    signal: controller.signal,
  });
  await expect(run).rejects.toThrow();
  expect(sizes).toEqual([50, 50]);
});

it("creates a project only for a batch it sends, and stops after that batch is in", async () => {
  const source = await readExport([
    ...Array.from({ length: 50 }, (_, index) => claude(`a${index}`, "first")),
    claude("b", "second"),
  ]);
  const created: Array<string | null> = [];
  const sent: Array<string> = [];
  const controller = new AbortController();
  const run = importWebChats({
    source,
    picked: new Set(source.chats.map(({ key }) => key)),
    existing: new Map(),
    separateProjects: true,
    projectFor: async (projectKey) => {
      created.push(projectKey);
      controller.abort();
      return { projectId: ProjectId.make(`new-${projectKey}`), created: true };
    },
    send: async (projectId, chats, signal) => {
      signal?.throwIfAborted();
      sent.push(projectId);
      return result(chats.length);
    },
    onProgress: () => {},
    signal: controller.signal,
  });
  await expect(run).rejects.toThrow();
  expect(created).toEqual(["first"]);
  expect(sent).toEqual(["new-first"]);
});
