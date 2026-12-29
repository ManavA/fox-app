import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { PairingSnapshot, PairingStep } from "@t3tools/contracts/pairing";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Filter from "effect/Filter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PairDoor from "./PairDoor.ts";
import * as PairFinder from "./PairFinder.ts";
import * as PairKeys from "./PairKeys.ts";
import * as PairedComputers from "./PairedComputers.ts";

export const layerPairNetwork = Layer.mergeAll(
  Layer.succeed(PairDoor.PairNetwork, {
    host: "127.0.0.1",
    ports: [0],
    addresses: () => ["127.0.0.1"],
    group: { address: "239.255.70.79", port: 20_000 + (process.pid % 10_000) },
    beacon: Duration.millis(20),
    firstRequest: Duration.millis(300),
  }),
  Layer.succeed(PairedComputers.PairTiming, {
    code: Duration.minutes(5),
    poll: Duration.millis(5),
    contact: Duration.minutes(1),
  }),
);

/** One computer with its own store, key and door on loopback. */
export const makeComputer = Effect.fn("makeComputer")(function* (
  id: string,
  timing?: Partial<PairedComputers.PairTimings>,
) {
  const descriptor = descriptorOf(id, `Computer ${id}`);
  const context = yield* PairedComputers.layer.pipe(
    Layer.provideMerge(PairKeys.layer),
    Layer.provideMerge(PairFinder.layer),
    Layer.provideMerge(PairDoor.layer),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(descriptor.environmentId),
        getDescriptor: Effect.succeed(descriptor),
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fox-pair-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provide(
      timing === undefined
        ? layerPairNetwork
        : Layer.merge(
            layerPairNetwork,
            Layer.effect(
              PairedComputers.PairTiming,
              Effect.map(PairedComputers.PairTiming, (base) => ({ ...base, ...timing })),
            ).pipe(Layer.provide(layerPairNetwork)),
          ),
    ),
    Layer.fresh,
    Layer.build,
  );
  const pairs = Context.get(context, PairedComputers.PairedComputers);
  const until = (matches: (snapshot: PairingSnapshot) => boolean) =>
    pairs.changes.pipe(Stream.filter(matches), Stream.runHead, Effect.map(Option.getOrThrow));
  const step = <S extends PairingStep["step"]>(name: S) =>
    pairs.changes.pipe(
      Stream.filterMap(
        Filter.make((snapshot: PairingSnapshot) =>
          snapshot.step.step === name
            ? Result.succeed(snapshot.step as Extract<PairingStep, { step: S }>)
            : Result.failVoid,
        ),
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  return {
    id: descriptor.environmentId,
    context,
    pairs,
    until,
    step,
    keys: Context.get(context, PairKeys.PairKeys),
    door: Context.get(context, PairDoor.PairDoor),
    secrets: Context.get(context, ServerSecretStore.ServerSecretStore),
  };
});
export type TestComputer = Effect.Success<ReturnType<typeof makeComputer>>;

/** Pairs two computers as two people would: code, both confirm. */
export const pairComputers = Effect.fn("pairComputers")(function* (
  a: TestComputer,
  b: TestComputer,
  access: {
    readonly asked: "memory" | "workers" | "full-access";
    readonly given?: "memory" | "workers" | "full-access";
  },
) {
  yield* a.pairs.showCode;
  const shown = yield* a.step("code");
  yield* b.pairs.join({ code: shown.code, address: shown.addresses[0]! });
  yield* b.pairs.confirm(access.asked);
  yield* a.until(({ step }) => step.step === "confirm" && step.asked !== null);
  yield* a.pairs.confirm(access.given ?? access.asked);
  yield* b.step("paired");
});
