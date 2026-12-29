// oxlint-disable-next-line effecttsgo/node-builtin-import -- The door passes requests to a Node server.
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { PairingSnapshot, PairingStep } from "@t3tools/contracts/pairing";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Filter from "effect/Filter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf, layerEnvironmentAuth, servePeer } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as PairDoor from "./PairDoor.ts";
import * as PairFinder from "./PairFinder.ts";
import * as PairKeys from "./PairKeys.ts";
import * as PairedComputers from "./PairedComputers.ts";
import * as PairedWorkers from "./PairedWorkers.ts";
import * as PairRoutes from "./PairRoutes.ts";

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
  let main: NodeHttp.Server | undefined;
  const context = yield* PairedComputers.layer.pipe(
    Layer.provideMerge(PairedWorkers.layer),
    Layer.provideMerge(PeerMcpClient.layer),
    Layer.provideMerge(PeerLinks.layer),
    Layer.provideMerge(PairKeys.layer),
    Layer.provideMerge(PairFinder.layer),
    Layer.provideMerge(PairDoor.layer),
    Layer.provideMerge(PairRoutes.layer),
    Layer.provide(Layer.succeed(PairDoor.MainServer, () => main)),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(descriptor.environmentId),
        getDescriptor: Effect.succeed(descriptor),
      }),
    ),
    Layer.provideMerge(layerEnvironmentAuth("fox-pair-")),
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
    auth: Context.get(context, EnvironmentAuth.EnvironmentAuth),
    links: Context.get(context, PeerLinks.PeerLinks),
    client: Context.get(context, PeerMcpClient.PeerMcpClient),
    /** Its main server with these agent tools, on a port of its own and behind the door. */
    serve: <E, R>(tools: Layer.Layer<never, E, R>) =>
      Layer.build(
        Layer.fresh(
          NodeHttpServer.layer(() => (main = NodeHttp.createServer()), {
            host: "127.0.0.1",
            port: 0,
          }),
        ),
      ).pipe(
        Effect.flatMap((server) =>
          servePeer(descriptor, tools, undefined, Layer.succeedContext(context)).pipe(
            Effect.provideContext(server),
          ),
        ),
      ),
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
