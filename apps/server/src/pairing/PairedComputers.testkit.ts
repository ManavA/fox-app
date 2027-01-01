// oxlint-disable-next-line effecttsgo/node-builtin-import -- The door passes requests to a Node server.
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { PairingSnapshot, PairingStep } from "@t3tools/contracts/pairing";
import type { Project } from "@t3tools/contracts/project";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Filter from "effect/Filter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import type * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf, layerEnvironmentAuth, servePeer } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as FoxPerson from "./FoxPerson.ts";
import * as MemorySync from "./MemorySync.ts";
import * as PairDoor from "./PairDoor.ts";
import * as PairFinder from "./PairFinder.ts";
import * as PairKeys from "./PairKeys.ts";
import * as PairRelay from "./PairRelay.ts";
import * as PairedComputers from "./PairedComputers.ts";
import * as PairedWorkers from "./PairedWorkers.ts";
import * as PairRoutes from "./PairRoutes.ts";

export const eventually = <A, E>(read: Effect.Effect<A, E>, matches: (value: A) => boolean) =>
  read.pipe(
    Effect.repeat({ until: matches, schedule: Schedule.spaced("20 millis") }),
    Effect.timeout("10 seconds"),
  );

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
    watch: Duration.minutes(1),
  }),
);

type MemoryLayer = Layer.Layer<
  MemorySync.MemorySync,
  never,
  PairKeys.PairKeys | ServerConfig.ServerConfig
>;
const time = "2026-01-01T00:00:00.000Z";

/** Memory sync over these projects; `run` stands in for the fox and git processes. */
export const layerMemory = (
  projects: ReadonlyArray<Pick<Project, "id" | "title" | "workspaceRoot">>,
  run: ProcessRunner.ProcessRunner["Service"]["run"],
  storeHome: string,
  executable: string | null = "/usr/bin/fox",
): MemoryLayer =>
  MemorySync.layer.pipe(
    Layer.provide(FoxPerson.layer),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ProcessRunner.ProcessRunner, { run }),
        Layer.succeed(SpawnExecutableResolution, (name) =>
          name === "fox" ? (executable ?? undefined) : undefined,
        ),
        Layer.succeed(HostProcess.Environment, { FOXDB_HOME: storeHome }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The list of projects is the input here; the real service needs the whole orchestrator.
        Layer.mock(ProjectService.ProjectService)({
          snapshot: Effect.succeed({
            projects: projects.map((project) => ({
              ...project,
              defaultModelSelection: null,
              scripts: [],
              createdAt: time,
              updatedAt: time,
              deletedAt: null,
            })),
            updatedAt: time,
          }),
        }),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );
const layerNoFox = layerMemory([], () => Effect.die("no fox"), "/nonexistent", null);

/** One computer with its own store, key and door on loopback. */
export const makeComputer = Effect.fn("makeComputer")(function* (
  id: string,
  timing?: Partial<PairedComputers.PairTimings>,
  memory: MemoryLayer = layerNoFox,
  addresses: () => ReadonlyArray<string> = () => ["127.0.0.1"],
) {
  const layerNetwork = Layer.merge(
    layerPairNetwork,
    Layer.effect(
      PairDoor.PairNetwork,
      Effect.map(PairDoor.PairNetwork, (network) => ({ ...network, addresses })),
    ).pipe(Layer.provide(layerPairNetwork)),
  );
  const descriptor = descriptorOf(id, `Computer ${id}`, {
    linkThreadStream: true,
    linkAnswers: true,
  });
  let main: NodeHttp.Server | undefined;
  const context = yield* PairedComputers.layer.pipe(
    Layer.provideMerge(PairedWorkers.layer),
    Layer.provideMerge(memory),
    Layer.provideMerge(PeerMcpClient.layer),
    Layer.provideMerge(PeerLinks.layer),
    Layer.provideMerge(PairRelay.layer),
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
        ? layerNetwork
        : Layer.merge(
            layerNetwork,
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
    main: () => main,
    pairs,
    memory: Context.get(context, MemorySync.MemorySync),
    until,
    step,
    keys: Context.get(context, PairKeys.PairKeys),
    door: Context.get(context, PairDoor.PairDoor),
    secrets: Context.get(context, ServerSecretStore.ServerSecretStore),
    auth: Context.get(context, EnvironmentAuth.EnvironmentAuth),
    links: Context.get(context, PeerLinks.PeerLinks),
    client: Context.get(context, PeerMcpClient.PeerMcpClient),
    /** Its main server with these agent tools, on a port of its own and behind the door. */
    serve: <E, R, E2 = never, R2 = never>(
      tools: Layer.Layer<never, E, R>,
      routes?: Layer.Layer<never, E2, R2>,
    ) =>
      Layer.build(
        Layer.fresh(
          NodeHttpServer.layer(() => (main = NodeHttp.createServer()), {
            host: "127.0.0.1",
            port: 0,
          }),
        ),
      ).pipe(
        Effect.flatMap((server) =>
          servePeer(descriptor, tools, routes, Layer.succeedContext(context)).pipe(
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
