import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { NativeBinding } from "./macProcessEnvironment.ts";

const LIBRARY = "t3-macos-process-environment";
// sys/proc_info.h, bsd/sys/coalition.h and the private sandbox.h
const PROC_PIDVNODEPATHINFO = 9;
const PROC_PIDCOALITIONINFO = 20;
const COALITION_BYTES = 40;
const VNODE_PATH_BYTES = 2352;
const CWD_OFFSET = 152;
const SANDBOX_FILTER_PATH = 1;
const SANDBOX_CHECK_NO_REPORT = 0x40000000;

export interface MacSandboxState {
  /**
   * What launchd started together. A process inherits it and cannot leave it, so it still names
   * the app after the process detached itself and emptied its environment.
   */
  readonly coalition: string;
  readonly sandboxed: boolean;
  readonly cwd: string | undefined;
  /** Whether its sandbox lets it write in one of the folders. */
  readonly canWrite: boolean;
}

/** What the kernel says of each process; undefined when it cannot be asked. */
export const readMacSandboxes = Effect.fn("process.readMacSandboxes")(function* (
  pids: ReadonlyArray<number>,
  folders: ReadonlyArray<string>,
) {
  const binding = yield* NativeBinding;
  if (binding === null) return undefined;
  const { DataType, load } = binding;
  const arm = (yield* HostProcess.Architecture) === "arm64";
  const text = (value: string) => Buffer.from(`${value}\0`);

  const pidInfo = (pid: number, flavor: number, size: number) => {
    const output = Buffer.alloc(size);
    const read = load({
      library: LIBRARY,
      funcName: "proc_pidinfo",
      retType: DataType.I32,
      paramsType: [DataType.I32, DataType.I32, DataType.BigInt, DataType.U8Array, DataType.I32],
      paramsValue: [pid, flavor, 0n, output, size],
    });
    return read === size ? output : undefined;
  };
  // Variadic: on Apple silicon its last argument goes on the stack, after eight registers.
  const filler = arm ? [0n, 0n, 0n, 0n, 0n] : [];
  const mayWrite = (pid: number, folder: string) =>
    load({
      library: LIBRARY,
      funcName: "sandbox_check",
      retType: DataType.I32,
      paramsType: [
        DataType.I32,
        DataType.U8Array,
        DataType.I32,
        ...filler.map(() => DataType.BigInt),
        DataType.U8Array,
      ],
      paramsValue: [
        pid,
        text("file-write-data"),
        SANDBOX_FILTER_PATH | SANDBOX_CHECK_NO_REPORT,
        ...filler,
        text(folder),
      ],
    }) !== 1;

  return new Map(
    pids.flatMap((pid): ReadonlyArray<readonly [number, MacSandboxState]> => {
      const coalition = pidInfo(pid, PROC_PIDCOALITIONINFO, COALITION_BYTES);
      if (coalition === undefined) return [];
      const sandboxed =
        load({
          library: LIBRARY,
          funcName: "sandbox_check",
          retType: DataType.I32,
          paramsType: [DataType.I32, DataType.BigInt, DataType.I32],
          paramsValue: [pid, 0n, 0],
        }) !== 0;
      const paths = pidInfo(pid, PROC_PIDVNODEPATHINFO, VNODE_PATH_BYTES);
      const cwd = paths?.subarray(CWD_OFFSET, paths.indexOf(0, CWD_OFFSET)).toString("utf8");
      const inside = folders.some(
        (folder) => cwd !== undefined && (cwd === folder || cwd.startsWith(`${folder}/`)),
      );
      const asked = inside ? [...folders, cwd!] : folders;
      return [
        [
          pid,
          {
            coalition: String(coalition.readBigUInt64LE()),
            sandboxed,
            cwd,
            canWrite: sandboxed && asked.some((folder) => mayWrite(pid, folder)),
          },
        ],
      ];
    }),
  );
});
