import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

interface ImportDialogRequest {
  /** The computer to import on; null picks this one. */
  readonly environmentId: EnvironmentId | null;
}

export const useImportDialogRequest = create<{ readonly request: ImportDialogRequest | null }>(
  () => ({ request: null }),
);

/** Opens the dialog that brings in projects and chats from other apps. */
export function openImport(environmentId: EnvironmentId | null = null) {
  useImportDialogRequest.setState({ request: { environmentId } });
}

export function closeImport() {
  useImportDialogRequest.setState({ request: null });
}
