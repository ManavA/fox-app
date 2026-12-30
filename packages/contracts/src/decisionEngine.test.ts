import * as Schema from "effect/Schema";
import { expect, test } from "vite-plus/test";
import { DecisionAnswer, DecisionRequest, DecisionSettings } from "./decisionEngine.ts";
import { LocalModelDownloadStatus } from "./localModels.ts";

test("decisions, settings and download progress round-trip over JSON", () => {
  const request = {
    kind: "lesson-relevance",
    state: { task: "Look at the old importer" },
    options: ["relevant", "unrelated"],
    fallback: "unrelated",
  } satisfies DecisionRequest;
  const answer = {
    choice: "unrelated",
    confidence: 0,
    by: "fallback",
  } satisfies DecisionAnswer;
  const settings = {
    enabled: true,
    modelId: "clef-flash",
    programPath: null,
    kinds: { "worker-question": "on", "lesson-relevance": "auto", "check-focus": "off" },
  } satisfies DecisionSettings;
  const progress = {
    modelId: "clef-flash",
    state: "downloading",
    downloadedBytes: 1000,
    totalBytes: 6_732_781_824,
    inUse: false,
    error: null,
  } satisfies LocalModelDownloadStatus;
  for (const [codec, value] of [
    [DecisionRequest, request],
    [DecisionAnswer, answer],
    [DecisionSettings, settings],
    [LocalModelDownloadStatus, progress],
  ] as const) {
    expect(Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(value)))).toEqual(value);
  }
});
