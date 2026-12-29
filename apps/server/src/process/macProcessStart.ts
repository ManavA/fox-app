import * as Effect from "effect/Effect";

import { NativeBinding } from "./macProcessEnvironment.ts";

// sys/proc_info.h: struct proc_bsdinfo
const PROC_PIDTBSDINFO = 3;
const BSD_INFO_BYTES = 136;
const PPID_OFFSET = 16;
const START_SECONDS_OFFSET = 120;
const START_MICROSECONDS_OFFSET = 128;

/** Reads the parent and the start in microseconds; null when the system library is not there. */
export const makeMacProcessStart = Effect.gen(function* () {
  const binding = yield* NativeBinding;
  if (binding === null) return null;
  const { DataType, load } = binding;
  return (pid: number) => {
    const output = Buffer.alloc(BSD_INFO_BYTES);
    const read = load({
      library: "t3-macos-process-environment",
      funcName: "proc_pidinfo",
      retType: DataType.I32,
      paramsType: [DataType.I32, DataType.I32, DataType.BigInt, DataType.U8Array, DataType.I32],
      paramsValue: [pid, PROC_PIDTBSDINFO, 0n, output, BSD_INFO_BYTES],
    });
    if (read !== BSD_INFO_BYTES) return undefined;
    const startedAt =
      output.readBigUInt64LE(START_SECONDS_OFFSET) * 1_000_000n +
      output.readBigUInt64LE(START_MICROSECONDS_OFFSET);
    return { parent: output.readUInt32LE(PPID_OFFSET), startedAt: String(startedAt) };
  };
});
