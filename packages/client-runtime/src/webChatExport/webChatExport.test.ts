import * as NodeZlib from "node:zlib";
import { WebChatImportInput } from "@t3tools/contracts/agentSessions";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { readWebChatExport, readWebChats, type WebChatExport } from "./webChatExport.ts";

const decodeImportInput = Schema.decodeSync(WebChatImportInput);

const node = (
  id: string,
  parent: string | null,
  role: string,
  content: unknown,
  extra: Record<string, unknown> = {},
) => ({
  id,
  parent,
  children: [],
  message: {
    id,
    author: { role },
    create_time: 1_706_774_400,
    content: typeof content === "string" ? { content_type: "text", parts: [content] } : content,
    recipient: "all",
    metadata: {},
    ...extra,
  },
});

const chatGpt = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  conversation_id: id,
  title: "Bread",
  create_time: 1_706_774_400,
  update_time: 1_706_860_800.5,
  current_node: "answer",
  mapping: {
    root: { id: "root", parent: null, children: ["ask"], message: null },
    ask: node("ask", "root", "user", "How long?"),
    old: node("old", "ask", "assistant", "An answer that was regenerated"),
    answer: node("answer", "ask", "assistant", "Forty minutes."),
  },
  ...overrides,
});

const claude = (uuid: string, overrides: Record<string, unknown> = {}) => ({
  uuid,
  name: "Garden",
  created_at: "2025-03-01T10:00:00.000000Z",
  updated_at: "2025-03-02T10:00:00.000000Z",
  account: { uuid: "account" },
  chat_messages: [
    {
      uuid: "m1",
      sender: "human",
      text: "When do I plant?",
      content: [{ type: "text", text: "When do I plant?" }],
      created_at: "2025-03-01T10:00:00.000000Z",
      attachments: [],
      files: [],
    },
    {
      uuid: "m2",
      sender: "assistant",
      text: "In April.",
      content: [
        { type: "thinking", thinking: "Secret reasoning" },
        { type: "tool_use", name: "search", input: { q: "x" } },
        { type: "text", text: "In April." },
      ],
      created_at: "2025-03-02T10:00:00.000000Z",
      attachments: [],
      files: [],
    },
  ],
  ...overrides,
});

const jsonFile = (value: unknown, name = "conversations.json") =>
  new File([JSON.stringify(value)], name, { lastModified: Date.parse("2026-01-01T00:00:00Z") });

function zipFile(
  entries: ReadonlyArray<readonly [name: string, contents: string | Buffer]>,
  { flags = 0, store = false } = {},
) {
  const locals: Array<Buffer> = [];
  const directory: Array<Buffer> = [];
  let offset = 0;
  for (const [name, contents] of entries) {
    const raw = Buffer.from(contents);
    const data = store ? raw : NodeZlib.deflateRawSync(raw);
    const encoded = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(encoded.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(store ? 0 : 8, 10);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(raw.length, 24);
    record.writeUInt16LE(encoded.length, 28);
    record.writeUInt32LE(offset, 42);
    locals.push(local, encoded, data);
    directory.push(record, encoded);
    offset += local.length + encoded.length + data.length;
  }
  const directoryBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return new File([Buffer.concat([...locals, directoryBytes, end])], "export.zip");
}

async function readAll(source: WebChatExport) {
  const chats = [];
  for await (const { chat } of readWebChats(source, new Set(source.chats.map(({ key }) => key)))) {
    chats.push(chat);
  }
  return chats;
}

const messagesOf = async (...elements: ReadonlyArray<unknown>) =>
  (await readAll(await readWebChatExport([jsonFile(elements)]))).map(({ messages }) =>
    messages.map(({ role, text }) => [role, text]),
  );

describe("ChatGPT exports", () => {
  it("follows the branch the person last saw and keeps the title and dates", async () => {
    const found = await readWebChatExport([jsonFile([chatGpt("c1")])]);
    expect(found.chats).toMatchObject([
      { key: "chatgpt:c1", title: "Bread", messageCount: 2, projectKey: null },
    ]);
    const chats = await readAll(found);
    expect(chats).toEqual([
      {
        source: "chatgpt",
        id: "c1",
        title: "Bread",
        createdAt: "2024-02-01T08:00:00.000Z",
        updatedAt: "2024-02-02T08:00:00.500Z",
        messages: [
          { role: "user", text: "How long?", createdAt: "2024-02-01T08:00:00.000Z" },
          { role: "assistant", text: "Forty minutes.", createdAt: "2024-02-01T08:00:00.000Z" },
        ],
        omittedMessageCount: 0,
        omittedMedia: false,
      },
    ]);
    // What the parser returns is what the server accepts.
    decodeImportInput({ projectId: ProjectId.make("p"), chats });
  });

  it("leaves out hidden text, tools, reasoning and media, and says that media is missing", async () => {
    const mapping = {
      system: node("system", null, "system", "You are ChatGPT"),
      context: node("context", "system", "user", "About me", {
        metadata: { is_visually_hidden_from_conversation: true },
      }),
      ask: node("ask", "context", "user", {
        content_type: "multimodal_text",
        parts: [
          { content_type: "image_asset_pointer", asset_pointer: "file-service://x" },
          { content_type: "audio_transcription", text: "What is this?" },
        ],
      }),
      thought: node("thought", "ask", "assistant", { content_type: "thoughts", thoughts: [] }),
      call: node("call", "thought", "assistant", "search()", { recipient: "web.run" }),
      tool: node("tool", "call", "tool", "Tool output"),
      answer: node(
        "answer",
        "tool",
        "assistant",
        'A \ue200entity\ue202["animal","heron"]\ue201\ue200cite\ue202turn0search0\ue201, see \ue200url\ue202this\ue202https://example.com\ue201.',
      ),
    };
    const [chat] = await readAll(await readWebChatExport([jsonFile([chatGpt("c1", { mapping })])]));
    expect(chat?.messages.map(({ text }) => text)).toEqual([
      "What is this?",
      "A heron, see this (https://example.com).",
    ]);
    expect(chat?.omittedMedia).toBe(true);
  });

  it("survives loops, missing nodes and odd shapes", async () => {
    const loop = {
      a: node("a", "b", "user", "Ask"),
      b: node("b", "a", "assistant", "Reply"),
    };
    expect(
      await messagesOf(
        chatGpt("loop", { mapping: loop, current_node: "b" }),
        chatGpt("lost", { current_node: "gone" }),
        chatGpt("proto", { current_node: "__proto__", mapping: {} }),
        chatGpt("null", { mapping: { answer: null } }),
        chatGpt("../../etc/passwd"),
        null,
        7,
        "text",
        [],
        { mapping: [] },
      ),
    ).toEqual([
      [
        ["user", "Ask"],
        ["assistant", "Reply"],
      ],
      [
        ["user", "How long?"],
        ["assistant", "Forty minutes."],
      ],
    ]);
  });

  it("keeps the first request and the newest messages of a very long chat", async () => {
    const mapping = Object.fromEntries(
      Array.from({ length: 1_200 }, (_, index) => [
        `n${index}`,
        node(`n${index}`, index === 0 ? null : `n${index - 1}`, "user", `Message ${index}`),
      ]),
    );
    const [chat] = await readAll(
      await readWebChatExport([jsonFile([chatGpt("long", { mapping, current_node: "n1199" })])]),
    );
    expect(chat?.messages).toHaveLength(1_000);
    expect(chat?.omittedMessageCount).toBe(200);
    expect(chat?.messages[0]?.text).toBe("Message 0");
    expect(chat?.messages.at(-1)?.text).toBe("Message 1199");
  });
});

describe("Claude exports", () => {
  it("reads chat_messages without thinking or tools, and older messages with only text", async () => {
    const older = claude("c2", {
      chat_messages: [{ sender: "human", text: "Only text", created_at: "bad date" }],
    });
    expect(await messagesOf(claude("c1"), older)).toEqual([
      [
        ["user", "When do I plant?"],
        ["assistant", "In April."],
      ],
      [["user", "Only text"]],
    ]);
  });

  it("keeps only the current branch when an edited message left more than one", async () => {
    const message = (uuid: string, parent: string, sender: string, minute: number) => ({
      uuid,
      parent_message_uuid: parent,
      sender,
      text: uuid,
      created_at: `2025-03-01T10:0${minute}:00Z`,
    });
    const root = "00000000-0000-4000-8000-000000000000";
    const edited = [
      message("question", root, "human", 0),
      message("answer", "question", "assistant", 1),
      message("old follow-up", "answer", "human", 2),
      message("old answer", "old follow-up", "assistant", 3),
      message("new follow-up", "answer", "human", 4),
      message("new answer", "new follow-up", "assistant", 5),
    ];
    const texts = async (chat: unknown) => (await messagesOf(chat))[0]?.map(([, body]) => body);
    expect(await texts(claude("c1", { chat_messages: edited }))).toEqual([
      "question",
      "answer",
      "new follow-up",
      "new answer",
    ]);
    expect(
      await texts(claude("c1", { chat_messages: edited, current_leaf_message_uuid: "old answer" })),
    ).toEqual(["question", "answer", "old follow-up", "old answer"]);
    // Without a fork nothing is dropped, even when a parent is missing from the file.
    expect(await texts(claude("c1", { chat_messages: [edited[0], edited[2], edited[3]] }))).toEqual(
      ["question", "old follow-up", "old answer"],
    );
  });

  it("names projects from the export's project list", async () => {
    const found = await readWebChatExport([
      zipFile([
        ["projects/p1.json", JSON.stringify({ uuid: "p1", name: "Allotment" })],
        [
          "conversations.json",
          JSON.stringify([claude("c1", { project_uuid: "p1" }), claude("c2")]),
        ],
      ]),
      jsonFile([chatGpt("c3", { gizmo_id: "g-p-123" }), chatGpt("c4", { gizmo_id: "g-custom" })]),
    ]);
    expect(found.projects).toEqual([
      { key: "p1", source: "claude", name: "Allotment" },
      { key: "g-p-123", source: "chatgpt", name: null },
    ]);
    expect(Object.fromEntries(found.chats.map((chat) => [chat.key, chat.projectKey]))).toEqual({
      "claude:c1": "p1",
      "claude:c2": null,
      "chatgpt:c3": "g-p-123",
      "chatgpt:c4": null,
    });
  });
});

describe("export files", () => {
  it("reads numbered parts of a zip, takes the newest copy of a chat and only the picked ones", async () => {
    const newer = chatGpt("c1", { title: "Bread, again", update_time: 1_800_000_000 });
    const found = await readWebChatExport([
      zipFile([
        ["../../conversations-000.json", JSON.stringify([chatGpt("c1"), chatGpt("c2")])],
        ["export/conversations-001.json", JSON.stringify([newer, chatGpt("c3")])],
        ["export/notes.json", JSON.stringify([chatGpt("ignored")])],
      ]),
    ]);
    expect(found.chats.map(({ key, title }) => [key, title])).toEqual([
      ["chatgpt:c1", "Bread, again"],
      ["chatgpt:c2", "Bread"],
      ["chatgpt:c3", "Bread"],
    ]);
    const picked = [];
    for await (const { chat } of readWebChats(found, new Set(["chatgpt:c1"]))) {
      picked.push(chat.title);
    }
    expect(picked).toEqual(["Bread, again"]);
  });

  it("keeps the other chats when one is broken or the file is cut short", async () => {
    const contents = JSON.stringify([chatGpt("c1"), { broken: 1 }, chatGpt("c2"), chatGpt("c3")]);
    const cut = contents.replace('"broken":1', '"broken":oops').slice(0, -40);
    const found = await readWebChatExport([new File([cut], "conversations.json")]);
    expect(found.chats.map(({ key }) => key)).toEqual(["chatgpt:c1", "chatgpt:c2"]);
    expect(found.unreadableCount).toBe(2);
  });

  it("stops at a zip bomb before unpacking it", async () => {
    const bomb = zipFile([["conversations.json", Buffer.alloc(64 * 1024 * 1024, 0x20)]]);
    expect(bomb.size).toBeLessThan(100_000);
    await expect(readWebChatExport([bomb])).rejects.toMatchObject({ code: "too-large" });
  });

  it.each([
    ["not-an-export", () => jsonFile({ hello: "world" })],
    ["not-an-export", () => zipFile([["photo.json", "[]"]])],
    ["manifest-only", () => jsonFile({ files: [{ export_url: "x" }] }, "manifest.json")],
    ["encrypted", () => zipFile([["conversations.json", "[]"]], { flags: 1 })],
    ["damaged", () => new File(["PK\u0003\u0004 not a zip"], "export.zip")],
    [
      "damaged",
      () => {
        const zip = zipFile([["conversations.json", JSON.stringify([chatGpt("c1")])]]);
        return new File([zip.slice(0, 40), new Uint8Array(20), zip.slice(60)], "export.zip");
      },
    ],
  ] as const)("refuses a file with %s", async (code, file) => {
    await expect(readWebChatExport([file()])).rejects.toMatchObject({ code });
  });

  it("stops when the person cancels", async () => {
    await expect(
      readWebChatExport([jsonFile([chatGpt("c1")])], { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
  });
});
