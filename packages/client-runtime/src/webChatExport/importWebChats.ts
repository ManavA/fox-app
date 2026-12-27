import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  WEB_CHATS_PER_IMPORT,
  type WebChat,
  type WebChatImportResult,
} from "@t3tools/contracts/agentSessions";

import { readWebChats, type WebChatExport, type WebChatSummary } from "./webChatExport.ts";

// Keeps one request small enough to leave room for the rest of the app's traffic.
const MAX_BATCH_TEXT_LENGTH = 1_000_000;

export interface WebChatImportTotals extends WebChatImportResult {
  readonly done: number;
  readonly total: number;
}

/** The Fox project each project of the export already went to in an earlier import. */
export function earlierImportProjects(
  chats: ReadonlyArray<WebChatSummary>,
  existing: ReadonlyMap<string, ProjectId>,
): ReadonlyMap<string | null, ProjectId> {
  const projects = new Map<string | null, ProjectId>();
  for (const { key, projectKey } of chats) {
    const projectId = existing.get(key);
    if (projectId !== undefined && !projects.has(projectKey)) projects.set(projectKey, projectId);
  }
  return projects;
}

/**
 * Sends the picked chats in small batches, so stopping keeps the ones already sent. A chat that
 * is already in Fox stays in its project; `projectFor` is asked once for each other destination.
 */
export async function importWebChats(input: {
  readonly source: WebChatExport;
  readonly picked: ReadonlySet<string>;
  readonly existing: ReadonlyMap<string, ProjectId>;
  /** Keeps the export's own projects apart instead of putting every chat in one project. */
  readonly separateProjects: boolean;
  /** Null stands for the chats outside the export's projects. */
  readonly projectFor: (projectKey: string | null) => Promise<ProjectId>;
  readonly send: (
    projectId: ProjectId,
    chats: ReadonlyArray<WebChat>,
  ) => Promise<WebChatImportResult>;
  readonly onProgress: (totals: WebChatImportTotals) => void;
  readonly signal: AbortSignal;
}): Promise<WebChatImportTotals> {
  const projectKeys = new Map(input.source.chats.map(({ key, projectKey }) => [key, projectKey]));
  const destinations = new Map<string | null, ProjectId>();
  const batches = new Map<ProjectId, { chats: Array<WebChat>; length: number }>();
  let totals: WebChatImportTotals = {
    done: 0,
    total: input.picked.size,
    importedCount: 0,
    existingCount: 0,
    skippedCount: 0,
  };

  const destinationOf = async (key: string) => {
    const existing = input.existing.get(key);
    if (existing !== undefined) return existing;
    const projectKey = input.separateProjects ? (projectKeys.get(key) ?? null) : null;
    const known = destinations.get(projectKey);
    if (known !== undefined) return known;
    const created = await input.projectFor(projectKey);
    destinations.set(projectKey, created);
    return created;
  };
  const flush = async (projectId: ProjectId) => {
    const batch = batches.get(projectId);
    if (batch === undefined) return;
    batches.delete(projectId);
    input.signal.throwIfAborted();
    const result = await input.send(projectId, batch.chats);
    totals = {
      ...totals,
      done: totals.done + batch.chats.length,
      importedCount: totals.importedCount + result.importedCount,
      existingCount: totals.existingCount + result.existingCount,
      skippedCount: totals.skippedCount + result.skippedCount,
    };
    input.onProgress(totals);
  };

  for await (const { key, chat } of readWebChats(input.source, input.picked, input.signal)) {
    const projectId = await destinationOf(key);
    const length = chat.messages.reduce((sum, { text }) => sum + text.length, 0);
    const waiting = batches.get(projectId);
    if (waiting !== undefined && waiting.length + length > MAX_BATCH_TEXT_LENGTH) {
      await flush(projectId);
    }
    const batch = batches.get(projectId) ?? { chats: [], length: 0 };
    batch.chats.push(chat);
    batch.length += length;
    batches.set(projectId, batch);
    if (batch.chats.length === WEB_CHATS_PER_IMPORT) await flush(projectId);
    // Many small projects would otherwise hold a batch each until the end.
    else if (batches.size > 20) await flush(batches.keys().next().value!);
  }
  for (const projectId of batches.keys()) await flush(projectId);
  // A picked chat the file no longer gives back counts as skipped, not as lost without a word.
  const missing = totals.total - totals.done;
  totals = { ...totals, done: totals.total, skippedCount: totals.skippedCount + missing };
  input.onProgress(totals);
  return totals;
}
