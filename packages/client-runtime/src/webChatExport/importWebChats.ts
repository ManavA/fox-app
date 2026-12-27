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

interface Batch {
  readonly destination: { readonly projectId: ProjectId } | { readonly projectKey: string | null };
  readonly chats: Array<WebChat>;
  length: number;
}

/**
 * Sends the picked chats in small batches, so stopping keeps the ones already sent. A chat that
 * is already in Fox stays in its project; `projectFor` is asked once for each other destination,
 * just before its first batch goes out.
 */
export async function importWebChats(input: {
  readonly source: WebChatExport;
  readonly picked: ReadonlySet<string>;
  readonly existing: ReadonlyMap<string, ProjectId>;
  /** Keeps the export's own projects apart instead of putting every chat in one project. */
  readonly separateProjects: boolean;
  /** Null stands for the chats outside the export's projects. */
  readonly projectFor: (
    projectKey: string | null,
  ) => Promise<{ readonly projectId: ProjectId; readonly created: boolean }>;
  /** Without a signal the batch has to go through: its project was created for it. */
  readonly send: (
    projectId: ProjectId,
    chats: ReadonlyArray<WebChat>,
    signal: AbortSignal | undefined,
  ) => Promise<WebChatImportResult>;
  readonly onProgress: (totals: WebChatImportTotals) => void;
  readonly signal: AbortSignal;
}): Promise<WebChatImportTotals> {
  const projectKeys = new Map(input.source.chats.map(({ key, projectKey }) => [key, projectKey]));
  const destinations = new Map<string | null, ProjectId>();
  const batches = new Map<string, Batch>();
  let totals: WebChatImportTotals = {
    done: 0,
    total: input.picked.size,
    importedCount: 0,
    newerCount: 0,
    updatedCount: 0,
    existingCount: 0,
    skippedCount: 0,
  };

  const destinationOf = (key: string): Batch["destination"] => {
    const projectId = input.existing.get(key);
    return projectId === undefined
      ? { projectKey: input.separateProjects ? (projectKeys.get(key) ?? null) : null }
      : { projectId };
  };
  const resolve = async (destination: Batch["destination"]) => {
    if ("projectId" in destination) return { projectId: destination.projectId, created: false };
    const known = destinations.get(destination.projectKey);
    if (known !== undefined) return { projectId: known, created: false };
    const found = await input.projectFor(destination.projectKey);
    destinations.set(destination.projectKey, found.projectId);
    return found;
  };
  const flush = async (batchKey: string) => {
    const batch = batches.get(batchKey);
    if (batch === undefined) return;
    batches.delete(batchKey);
    input.signal.throwIfAborted();
    const { projectId, created } = await resolve(batch.destination);
    const result = await input.send(projectId, batch.chats, created ? undefined : input.signal);
    totals = {
      ...totals,
      done: totals.done + batch.chats.length,
      importedCount: totals.importedCount + result.importedCount,
      newerCount: totals.newerCount + result.newerCount,
      updatedCount: totals.updatedCount + result.updatedCount,
      existingCount: totals.existingCount + result.existingCount,
      skippedCount: totals.skippedCount + result.skippedCount,
    };
    input.onProgress(totals);
  };

  for await (const { key, chat } of readWebChats(input.source, input.picked, input.signal)) {
    const destination = destinationOf(key);
    const batchKey = JSON.stringify(destination);
    const length = chat.messages.reduce((sum, { text }) => sum + text.length, 0);
    const waiting = batches.get(batchKey);
    if (waiting !== undefined && waiting.length + length > MAX_BATCH_TEXT_LENGTH) {
      await flush(batchKey);
    }
    const batch = batches.get(batchKey) ?? { destination, chats: [], length: 0 };
    batch.chats.push(chat);
    batch.length += length;
    batches.set(batchKey, batch);
    if (batch.chats.length === WEB_CHATS_PER_IMPORT) await flush(batchKey);
    // Many small projects would otherwise hold a batch each until the end.
    else if (batches.size > 20) await flush(batches.keys().next().value!);
  }
  for (const batchKey of batches.keys()) await flush(batchKey);
  // A picked chat the file no longer gives back counts as skipped, not as lost without a word.
  const missing = totals.total - totals.done;
  totals = { ...totals, done: totals.total, skippedCount: totals.skippedCount + missing };
  input.onProgress(totals);
  return totals;
}
