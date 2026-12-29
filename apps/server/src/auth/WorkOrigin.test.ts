import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as WorkOrigin from "./WorkOrigin.ts";

const layer = Layer.merge(EnvironmentAuth.layer, WorkOrigin.layer).pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-work-origin-" })),
  Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("work may run while its computer has the access it had when it started it", () =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const { mayRun } = yield* WorkOrigin.LinkedWork;
    const { sessionId } = yield* auth.issueMcpClientSession({
      label: "Computer b",
      access: "full-access",
      peerLink: true,
      paired: true,
      client: { deviceType: "bot" },
    });
    const both = Effect.forEach(["full-access", "auto-accept-edits"] as const, (access) =>
      mayRun({ sessionId, label: "Computer b", access }),
    );
    expect(yield* both).toEqual([true, true]);
    yield* auth.pairedSession.setAccess(sessionId, "auto-accept-edits");
    expect(yield* both).toEqual([false, true]);
    yield* auth.pairedSession.end(sessionId);
    expect(yield* both).toEqual([false, false]);
    expect(yield* mayRun({ sessionId: "unknown", label: "Computer c" })).toBe(false);
  }).pipe(Effect.provide(layer)),
);
