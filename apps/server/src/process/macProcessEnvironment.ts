import * as NodeModule from "node:module";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

const LIB_SYSTEM = "t3-macos-process-environment";
// sys/sysctl.h
const CTL_KERN = 1;
const KERN_PROCARGS2 = 49;
/** macOS `ARG_MAX`, the most a process's arguments and environment can take. */
const ARG_MAX_BYTES = 1024 * 1024;

// A single-executable server resolves packages on disk only through `require`.
const requireForFfi = NodeModule.createRequire(import.meta.url);

/** Lazily loads `ffi-rs` and opens libSystem on first use; returns null if unavailable. */
export const NativeBinding = Context.Reference<Pick<
  typeof import("ffi-rs"),
  "DataType" | "load"
> | null>("t3/process/macProcessEnvironment/NativeBinding", {
  defaultValue: () => {
    try {
      const loaded = requireForFfi("ffi-rs") as typeof import("ffi-rs");
      loaded.open({ library: LIB_SYSTEM, path: "/usr/lib/libSystem.B.dylib" });
      return loaded;
    } catch {
      return null;
    }
  },
});

const readProcessArguments = Effect.fnUntraced(function* (pids: ReadonlyArray<number>) {
  const processes = new Map<number, { readonly count: number; readonly text: string }>();
  if (pids.length === 0) return processes;
  const binding = yield* NativeBinding;
  if (binding === null) return processes;
  yield* Effect.sync(() => {
    try {
      const { DataType, load } = binding;
      const output = Buffer.allocUnsafe(ARG_MAX_BYTES);
      const size = Buffer.alloc(8);
      const mib = Buffer.alloc(12);
      mib.writeInt32LE(CTL_KERN, 0);
      mib.writeInt32LE(KERN_PROCARGS2, 4);
      for (const pid of pids) {
        mib.writeInt32LE(pid, 8);
        size.writeBigUInt64LE(BigInt(output.byteLength));
        const result = load({
          library: LIB_SYSTEM,
          funcName: "sysctl",
          retType: DataType.I32,
          paramsType: [
            DataType.U8Array,
            DataType.U32,
            DataType.U8Array,
            DataType.U8Array,
            DataType.BigInt,
            DataType.BigInt,
          ],
          paramsValue: [mib, 3, output, size, 0n, 0n],
        });
        // The buffer starts with the 32-bit argument count.
        if (result === 0) {
          processes.set(pid, {
            count: output.readInt32LE(0),
            text: output.toString("utf8", 4, Number(size.readBigUInt64LE())),
          });
        }
      }
    } catch {
      // Processes read before the failure are kept.
    }
  });
  return processes;
});

/**
 * Each process's NUL-separated arguments and launch environment, as `ps -E` reads them. Setting
 * Node's `process.title` pads the arguments with NULs, where `ps` stops before the environment.
 * Processes that cannot be read are left out.
 */
export const readMacProcessArguments = Effect.fn("process.readMacProcessArguments")(function* (
  pids: ReadonlyArray<number>,
) {
  const read = yield* readProcessArguments(pids);
  return new Map([...read].map(([pid, { text }]) => [pid, text]));
});

/**
 * Each process's launch environment, without its arguments, which may only look like one. macOS
 * hides that of its own programs, such as `/bin/sh`: those are left out.
 */
export const readMacProcessEnvironments = Effect.fn("process.readMacProcessEnvironments")(
  function* (pids: ReadonlyArray<number>) {
    const environments = new Map<number, ReadonlyArray<string>>();
    for (const [pid, { count, text }] of yield* readProcessArguments(pids)) {
      // The path of the program, padding, `count` arguments, then the environment.
      const program = text.indexOf("\0");
      let at = program;
      while (text[at] === "\0") at++;
      for (let argument = 0; argument < count && at > 0; argument++)
        at = text.indexOf("\0", at) + 1;
      if (program < 0 || at <= 0) continue;
      const entries = text
        .slice(at)
        .split("\0")
        .filter((entry) => entry.includes("="));
      if (entries.length > 0) environments.set(pid, entries);
    }
    return environments;
  },
);
