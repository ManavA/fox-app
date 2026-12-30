import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect } from "vite-plus/test";
import { generate, output } from "./fox-kit.ts";
import { generateLogos, logosOutput } from "./fox-mac-logos.ts";
import { generateThemes, themesOutput } from "./fox-mac-themes.ts";

it.effect("keeps FoxKit in sync with the wire contracts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    expect(yield* fs.readFileString(output), "Run node scripts/fox-kit.ts").toEqual(
      yield* generate,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps native themes in sync with the shared catalog", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    expect(yield* fs.readFileString(themesOutput), "Run node scripts/fox-mac-themes.ts").toEqual(
      generateThemes(),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps native logos in sync with the web artwork", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    expect(yield* fs.readFileString(logosOutput), "Run node scripts/fox-mac-logos.ts").toEqual(
      yield* generateLogos,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
