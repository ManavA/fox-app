import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { FoxError } from "@t3tools/contracts/fox";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ResultHome from "../home/ResultHome.ts";
import * as FoxWorkspace from "../project/FoxWorkspace.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as ReviewOrder from "./ReviewOrder.ts";
import * as ReviewService from "./ReviewService.ts";

const missing = Effect.fail(new FoxError({ reason: "missing" }));

/** ReviewOrder over one real checkout. `fox` stands in for FoxDB, which is missing by default. */
export const layerReviewOrder = (input: {
  readonly workspaceRoot: string;
  readonly baseDir: string;
  readonly fox?: Pick<FoxWorkspace.FoxWorkspace["Service"], "inspect" | "answer">;
  readonly turnDiff?: string;
  readonly chatDiff?: string;
}) => {
  const config = ServerConfig.layerTest(input.workspaceRoot, input.baseDir);
  const node = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const git = GitVcsDriver.layer.pipe(Layer.provide(config), Layer.provide(node));
  const review = ReviewService.layer.pipe(
    Layer.provide(KnownWorkspaces.layer),
    Layer.provide(ProjectStore.layer),
    Layer.provide(
      VcsDriverRegistry.layer.pipe(
        Layer.provide(VcsProcess.layer),
        Layer.provide(config),
        Layer.provide(node),
      ),
    ),
    Layer.provide(ServerSettings.ServerSettingsService.layerTest({})),
    Layer.provide(config),
  );
  return ReviewOrder.layer.pipe(
    Layer.provide(review),
    Layer.provide(git),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(FoxWorkspace.FoxWorkspace, {
          memoryStorePath: "",
          resolve: () => missing,
          checkout: (cwd) => Effect.succeed({ cwd, prefix: "" }),
          isMainCheckout: () => Effect.succeed(true),
          localize: (_checkout, row) => Effect.succeed(row),
          run: () => Effect.die("not used"),
          testDiff: () => Effect.die("not used"),
          share: () => missing,
          inspect: () => missing,
          answer: () => missing,
          ...input.fox,
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- What a chat changed is the input; working it out has its own tests.
        Layer.mock(ResultHome.ResultHome)({
          chatChanges: () =>
            Effect.succeed({
              files: [],
              patch: input.chatDiff ?? "",
              truncated: false,
              known: true,
            }),
        }),
        Layer.succeed(CheckpointDiffQuery.CheckpointDiffQuery, {
          getTurnDiff: ({ threadId, fromTurnCount, toTurnCount }) =>
            Effect.succeed({ threadId, fromTurnCount, toTurnCount, diff: input.turnDiff ?? "" }),
          getFullThreadDiff: () => Effect.die("not used"),
        }),
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(NodeServices.layer),
  );
};
