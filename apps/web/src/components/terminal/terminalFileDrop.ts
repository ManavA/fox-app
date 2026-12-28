import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { indirectUploadRoute } from "@t3tools/client-runtime/connection";
import { translatableError } from "@t3tools/client-runtime/errors";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { fileAttachmentTooLargeMessage } from "@t3tools/client-runtime/state/attachments";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { getMessages, msg } from "gt-react";
import { resolveLocalFilePath } from "../chat/folderDrop";
import { readFolderDropTarget, resolveBackendPath } from "../chat/localBackendPath";
import type { WorkspaceFileDropEntry } from "../chat/workspaceFileDrop";
import { uploadBytes } from "~/lib/uploadAttachmentBytes";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { attachmentEnvironment } from "~/state/attachments";
import { readPreparedConnection } from "~/state/session";

function quoteForPosixShell(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

function quoteForWindowsShell(path: string): string {
  if (/[$`]/.test(path)) return `'${path.replaceAll("'", "''")}'`;
  return /^[\w:\\./-]+$/.test(path) ? path : `"${path}"`;
}

export function quoteDroppedPaths(paths: readonly string[], shell: "posix" | "windows"): string {
  const quote = shell === "windows" ? quoteForWindowsShell : quoteForPosixShell;
  return paths.map((path) => `${quote(path)} `).join("");
}

export async function resolveTerminalFile(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly entry: WorkspaceFileDropEntry;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: number) => void;
}): Promise<string> {
  const {
    entry: { file, directory },
    environmentId,
    threadId,
    signal,
  } = input;
  const target = readFolderDropTarget(environmentId, false);
  if (target !== "remote") {
    const localPath = resolveLocalFilePath(file, window.desktopBridge?.getPathForFile);
    if (localPath !== null) {
      const path = await resolveBackendPath(localPath, target);
      if (path !== null) return path;
    }
  }
  if (directory) throw translatableError(msg("Folders cannot be uploaded."));
  const connection = readPreparedConnection(environmentId);
  if (!connection) throw translatableError(msg("The environment is not connected."));
  const limit = indirectUploadRoute(connection)
    ? PROVIDER_SEND_TURN_MAX_FILE_BYTES
    : PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES;
  if (file.size > limit) {
    throw new Error(fileAttachmentTooLargeMessage(file.name, limit, await getMessages()));
  }
  signal.throwIfAborted();
  const mimeType = file.type.toLowerCase() || "application/octet-stream";
  const result = await runAtomCommand(
    appAtomRegistry,
    attachmentEnvironment.createUploadUrl,
    {
      environmentId,
      input: {
        type: "file",
        terminalThreadId: threadId,
        name: file.name,
        mimeType,
        sizeBytes: file.size,
      },
    },
    { reportFailure: false },
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
  const { terminalPath, relativeUrl } = result.value;
  if (!terminalPath) throw translatableError(msg("Update the terminal server to upload files."));
  const url = resolveAssetUrl(connection.httpBaseUrl, relativeUrl);
  if (!url) throw translatableError(msg("This connection cannot upload attachments."));
  await uploadBytes({
    url,
    file,
    mimeType,
    signal,
    onProgress: input.onProgress,
    onTransportFailure: () => {},
  });
  return terminalPath;
}
