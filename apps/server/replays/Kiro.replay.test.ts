import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

import { KiroOrchestratorReplayHarness } from "../src/orchestration-v2/Adapters/KiroAdapter.testkit.ts";
import {
  findReplayFixture,
  itRunsReplayFixtures,
  runReplayFixture,
} from "../testkit/ProviderReplayFixtures.ts";

describe("Kiro replay fixtures", () => {
  itRunsReplayFixtures("kiro", (input) =>
    runReplayFixture({ ...input, harness: KiroOrchestratorReplayHarness }).pipe(
      Effect.provide(NodeCrypto.layerSecureRandom),
    ),
  );

  it.effect("names the wrong message when a recording is out of date", () =>
    Effect.gen(function* () {
      const fixture = findReplayFixture("kiro_model_switch");
      const driver = fixture?.providers.find((provider) => provider.driver === "kiro");
      assert.isDefined(fixture);
      assert.isDefined(driver);
      const cause = yield* runReplayFixture({
        fixtureName: fixture.name,
        buildInput: fixture.buildInput,
        driver,
        transformTranscript: (transcript) => ({
          ...transcript,
          entries: transcript.entries.map((entry) =>
            entry.type === "expect_outbound"
              ? {
                  ...entry,
                  frame: JSON.parse(
                    JSON.stringify(entry.frame).replaceAll("running in Fox", "running in Old Name"),
                  ),
                }
              : entry,
          ),
        }),
        harness: KiroOrchestratorReplayHarness,
      }).pipe(Effect.provide(NodeCrypto.layerSecureRandom), Effect.sandbox, Effect.flip);
      const error = Cause.squash(cause);
      assert.instanceOf(error, Error);
      assert.include(error.message, "ACP replay mismatch");
      assert.include(error.message, "running in Fox");
      assert.include(error.message, "running in Old Name");
    }),
  );
});
