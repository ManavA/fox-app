import * as NodeAssert from "node:assert/strict";
import { test } from "vite-plus/test";
import { getLocalModel, localModelCatalog } from "./catalog.ts";
import { assessLocalModelFit } from "./modelFit.ts";

test("the pinned catalog offers six models for small choices and text jobs", () => {
  NodeAssert.equal(localModelCatalog.length, 6);
  NodeAssert.deepEqual(
    localModelCatalog.filter((model) => model.ready).map((model) => model.id),
    ["clef-flash", "clef", "clef-2", "qwen3.5-4b"],
  );
  for (const model of localModelCatalog) {
    NodeAssert.match(model.revision, /^[0-9a-f]{40}$/);
    for (const file of model.files) NodeAssert.match(file.sha256, /^[0-9a-f]{64}$/);
    if (model.id === "clef-2")
      NodeAssert.equal(
        model.files.find((file) => file.role === "projector")?.name.endsWith("Q8_0.gguf"),
        true,
      );
    else if (!model.ready) NodeAssert.ok(model.unavailableReason);
  }
});

test("hardware fit accounts for the projector, free disk space, and memory headroom", () => {
  const model = getLocalModel("clef-flash");
  const diskBytes = 100e9;
  const withProjector = assessLocalModelFit(getLocalModel("clef-2"), {
    platform: "apple-silicon",
    chip: null,
    memoryBytes: 100e9,
    diskBytes,
  });
  NodeAssert.equal(withProjector.requiredDiskBytes, 43_628_405_312);
  const cases = [
    { platform: "apple-silicon", memoryBytes: 12e9, diskBytes, rating: "does-not-fit" },
    { platform: "apple-silicon", memoryBytes: 24e9, diskBytes, rating: "fits" },
    { platform: "linux-graphics", memoryBytes: 16e9, diskBytes, rating: "tight" },
    { platform: "linux-graphics", memoryBytes: 16e9, diskBytes: 16.7e9, rating: "does-not-fit" },
    { platform: "linux-graphics", memoryBytes: null, diskBytes, rating: "does-not-fit" },
    { platform: "unsupported", memoryBytes: 128e9, diskBytes, rating: "does-not-fit" },
  ] as const;
  for (const { rating, ...hardware } of cases) {
    NodeAssert.equal(assessLocalModelFit(model, { chip: null, ...hardware }).rating, rating);
  }
});
