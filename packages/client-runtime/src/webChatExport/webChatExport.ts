// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- Plain promise code reading a chosen file, outside an Effect runtime.
import type { WebChat, WebChatSource } from "@t3tools/contracts/agentSessions";

import { WebChatExportError } from "./error.ts";
import { readJsonElements } from "./jsonElements.ts";
import { parseExportElement } from "./parse.ts";
import { listZipEntries, readBlob, readZipEntry, type ZipEntry } from "./zipEntries.ts";

const encoder = new TextEncoder();
const YIELD_AFTER_MS = 30;
const MAX_CHATS = 200_000;
// The names both vendors use: one file, numbered files, or a folder with one file per project.
const CHAT_FILE = /(?:^|\/)conversations(?:[-_ ]?\d+)?\.json$/i;
const PROJECT_FILE = /(?:^|\/)projects(?:\/[^/]+)?\.json$/i;

/** A chat the export holds, without its messages. */
export interface WebChatSummary {
  readonly key: string;
  readonly source: WebChatSource;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messageCount: number;
  readonly textBytes: number;
  readonly projectKey: string | null;
  readonly location: { readonly part: number; readonly index: number };
}

export interface WebChatProject {
  readonly key: string;
  readonly source: WebChatSource;
  /** Null when the export names no project, only its id. */
  readonly name: string | null;
}

interface ExportPart {
  readonly file: Blob;
  readonly entry: ZipEntry | null;
  readonly date: string;
}

export interface WebChatExport {
  /** Newest first. */
  readonly chats: ReadonlyArray<WebChatSummary>;
  readonly projects: ReadonlyArray<WebChatProject>;
  readonly unreadableCount: number;
  readonly parts: ReadonlyArray<ExportPart>;
}

type ExportFile = Blob & { readonly name?: string; readonly lastModified?: number };

function createPacer(signal: AbortSignal | undefined) {
  let last = Date.now();
  return async () => {
    signal?.throwIfAborted();
    if (Date.now() - last < YIELD_AFTER_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    last = Date.now();
    signal?.throwIfAborted();
  };
}

async function* paced(chunks: AsyncIterable<Uint8Array>, pace: () => Promise<void>) {
  for await (const chunk of chunks) {
    await pace();
    yield chunk;
  }
}

const readPart = ({ file, entry }: ExportPart) =>
  entry === null ? readBlob(file) : readZipEntry(file, entry);

async function listParts(files: ReadonlyArray<ExportFile>): Promise<ReadonlyArray<ExportPart>> {
  const parts: Array<ExportPart> = [];
  for (const file of files) {
    const date = new Date(file.lastModified ?? Date.now()).toISOString();
    const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    if (signature[0] !== 0x50 || signature[1] !== 0x4b) {
      parts.push({ file, entry: null, date });
      continue;
    }
    const entries = await listZipEntries(
      file,
      (name) => CHAT_FILE.test(name) || PROJECT_FILE.test(name),
    );
    for (const entry of entries) parts.push({ file, entry, date });
  }
  return parts;
}

/**
 * Lists the chats in the files of a ChatGPT or Claude data export. It reads the files piece by
 * piece and keeps only titles and dates; `readWebChats` goes back for the messages.
 */
export async function readWebChatExport(
  files: ReadonlyArray<ExportFile>,
  options: {
    readonly signal?: AbortSignal;
    readonly onProgress?: (chatCount: number) => void;
  } = {},
): Promise<WebChatExport> {
  const pace = createPacer(options.signal);
  const parts = await listParts(files);
  const chats = new Map<string, WebChatSummary>();
  const projectNames = new Map<string, string>();
  const usedProjects = new Map<string, WebChatSource>();
  let unreadableCount = 0;

  for (const [part, exportPart] of parts.entries()) {
    for await (const { index, value } of readJsonElements(paced(readPart(exportPart), pace))) {
      const element = parseExportElement(value, exportPart.date);
      if (element.type === "unreadable") unreadableCount += 1;
      if (element.type === "project") projectNames.set(element.project.id, element.project.name);
      if (element.type !== "chat") continue;
      const { chat, projectId, projectName } = element.parsed;
      if (projectId !== null) {
        usedProjects.set(projectId, chat.source);
        if (projectName !== null) projectNames.set(projectId, projectName);
      }
      const key = `${chat.source}:${chat.id}`;
      const known = chats.get(key);
      if (known !== undefined && known.updatedAt >= chat.updatedAt) continue;
      if (known === undefined && chats.size === MAX_CHATS) {
        throw new WebChatExportError({ code: "too-large" });
      }
      chats.set(key, {
        key,
        source: chat.source,
        title: chat.title,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        messageCount: chat.messages.length + chat.omittedMessageCount,
        textBytes: chat.messages.reduce(
          (sum, message) => sum + encoder.encode(message.text).length,
          0,
        ),
        projectKey: projectId,
        location: { part, index },
      });
      if (chats.size % 100 === 0) options.onProgress?.(chats.size);
    }
  }
  if (chats.size === 0) {
    if (files.some((file) => /(?:^|[-_ ])manifest[^/]*\.json$/i.test(file.name ?? ""))) {
      throw new WebChatExportError({ code: "manifest-only" });
    }
    throw new WebChatExportError({ code: unreadableCount > 0 ? "damaged" : "not-an-export" });
  }
  return {
    chats: [...chats.values()].sort((left, right) =>
      left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0,
    ),
    projects: Array.from(usedProjects, ([key, source]) => ({
      key,
      source,
      name: projectNames.get(key) ?? null,
    })),
    unreadableCount,
    parts,
  };
}

/** Reads the messages of the picked chats, one chat at a time, in the order of the files. */
export async function* readWebChats(
  source: WebChatExport,
  picked: ReadonlySet<string>,
  signal?: AbortSignal,
): AsyncGenerator<{ readonly key: string; readonly chat: WebChat }> {
  const pace = createPacer(signal);
  const byPart = Map.groupBy(
    source.chats.filter(({ key }) => picked.has(key)),
    ({ location }) => location.part,
  );
  for (const [part, summaries] of [...byPart].sort(([left], [right]) => left - right)) {
    const exportPart = source.parts[part]!;
    const keys = new Map(summaries.map(({ key, location }) => [location.index, key]));
    const elements = readJsonElements(paced(readPart(exportPart), pace), (index) =>
      keys.has(index),
    );
    for await (const { index, value } of elements) {
      const element = parseExportElement(value, exportPart.date);
      const key = keys.get(index);
      if (element.type === "chat" && key !== undefined) yield { key, chat: element.parsed.chat };
      keys.delete(index);
      if (keys.size === 0) break;
    }
  }
}
