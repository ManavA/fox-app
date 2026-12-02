import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

const CONFIG_MAX_BYTES = 4 * 1024 * 1024;

export const readFoxConfigurationFile = Effect.fnUntraced(
  function* (filename: string) {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(filename);
    if (info.type !== "File" || info.size > CONFIG_MAX_BYTES) return undefined;
    const file = yield* fs.open(filename, { flag: "r" });
    const bytes = yield* file.readAlloc(CONFIG_MAX_BYTES + 1);
    return Option.isNone(bytes) || bytes.value.length > CONFIG_MAX_BYTES
      ? undefined
      : new TextDecoder().decode(bytes.value);
  },
  Effect.scoped,
  Effect.orElseSucceed(() => undefined),
);
