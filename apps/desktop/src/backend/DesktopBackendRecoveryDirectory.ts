// oxlint-disable effecttsgo/node-builtin-import -- Main and the standalone recovery worker share these ownership checks.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

const RECOVERY_DIRECTORY_NAME = "fox-backend-recovery";
/** Used by T3 Code, and by Fox before it had its own. Fox only reads it. */
const SHARED_DIRECTORY_NAME = "t3code-backend-recovery";

export function ownsPrivateFile(info: { readonly uid: number; readonly mode: number }): boolean {
  return info.uid === NodeProcess.getuid?.() && (info.mode & 0o077) === 0;
}

export function recoveryDirectory(appDataDirectory: string, name = RECOVERY_DIRECTORY_NAME) {
  // Keep records on the system volume even if the T3 home or app lives on removable storage.
  const directoryPath = NodePath.join(appDataDirectory, name);

  const verify = async () => {
    const info = await NodeFSP.lstat(directoryPath);
    if (!info.isDirectory() || !ownsPrivateFile(info)) {
      throw new Error("Backend recovery records must be in an owner-only directory");
    }
  };

  return {
    path: directoryPath,
    verify,
    async hasNoPendingRecords(): Promise<boolean> {
      try {
        await verify();
        await using dir = await NodeFSP.opendir(directoryPath, { bufferSize: 1 });
        return (await dir.read()) === null;
      } catch (error) {
        // Defer every anomaly (permissions, symlink, I/O error) to the isolated recovery worker.
        return (error as NodeJS.ErrnoException)?.code === "ENOENT";
      }
    },
  };
}

/**
 * The folder to recover servers from. Until Fox tracks its first server in its own folder, that is
 * the shared one. A record's name hashes the data folder and the installed app, so Fox's records
 * there cannot be taken for T3 Code's.
 */
export async function recoverySource(appDataDirectory: string) {
  const own = recoveryDirectory(appDataDirectory);
  const missing = await NodeFSP.lstat(own.path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );
  return missing
    ? { directory: recoveryDirectory(appDataDirectory, SHARED_DIRECTORY_NAME), readOnly: true }
    : { directory: own, readOnly: false };
}

export const hasNoRecordsToRecover = async (appDataDirectory: string) =>
  (await recoverySource(appDataDirectory)).directory.hasNoPendingRecords();
