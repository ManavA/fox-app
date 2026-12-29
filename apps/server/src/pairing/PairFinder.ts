import * as NodeDgram from "node:dgram";

import { type NearbyComputer, PairComputer, PAIRING_PROTOCOL } from "@t3tools/contracts/pairing";
import { readOwnTailscaleComputers } from "@t3tools/tailscale";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { isPrivateNetworkAddress } from "../startupAccess.ts";
import type { PairIdentity } from "./pairCertificate.ts";
import { cleanComputer } from "./pairName.ts";
import * as PairClient from "./PairClient.ts";
import * as PairDoor from "./PairDoor.ts";

const MAX_MESSAGE_BYTES = 1_200;
const MAX_NEARBY = 20;
/** One device can claim many names. */
const MAX_NEARBY_PER_SOURCE = 3;
/** A computer that missed this many beacons no longer shows a code. */
const MISSED_BEACONS = 5;
const TAILNET_EVERY = Duration.seconds(5);
const MAX_TAILNET_COMPUTERS = 32;

const Beacon = Schema.Struct({
  pairing: Schema.Int,
  computer: PairComputer,
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
});
const BeaconJson = Schema.fromJsonString(Beacon);
const decodeBeacon = Schema.decodeUnknownOption(BeaconJson);
const encodeBeacon = Schema.encodeSync(BeaconJson);
const decodeInvitation = Schema.decodeUnknownOption(
  Schema.Struct({ computer: PairComputer, nonce: Schema.String }),
);

/** Lets two computers find each other while one shows a code. It carries no secret. */
export class PairFinder extends Context.Service<
  PairFinder,
  {
    /** Tells the local network that this computer shows a code, for as long as it runs. */
    readonly announce: (computer: PairComputer, port: number) => Effect.Effect<never>;
    /** Listens on the local network, and asks the person's own tailnet computers. */
    readonly nearby: (
      identity: PairIdentity,
      self: PairComputer,
    ) => Stream.Stream<ReadonlyArray<NearbyComputer>>;
  }
>()("t3/pairing/PairFinder") {}

const openSocket = Effect.acquireRelease(
  Effect.sync(() => {
    const socket = NodeDgram.createSocket({ type: "udp4", reuseAddr: true });
    // A network that goes away ends no pairing: the address can still be typed.
    socket.on("error", () => undefined);
    return socket;
  }),
  (socket) => Effect.sync(() => socket.close()),
);

const bind = (socket: NodeDgram.Socket, port: number) =>
  Effect.callback<boolean>((resume) => {
    socket.once("error", () => resume(Effect.succeed(false)));
    socket.bind(port, () => resume(Effect.succeed(true)));
  });

/** Some interfaces, such as a VPN's, have no multicast and throw. */
const attempt = (use: () => void) => {
  try {
    use();
    return true;
  } catch {
    return false;
  }
};

const make = Effect.gen(function* () {
  const door = yield* PairDoor.PairDoor;
  const { group, beacon } = yield* PairDoor.PairNetwork;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const askTailnet = Effect.fn("PairFinder.askTailnet")(function* (identity: PairIdentity) {
    const addresses = yield* readOwnTailscaleComputers.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    const found = yield* Effect.forEach(
      addresses.slice(0, MAX_TAILNET_COMPUTERS),
      (address) =>
        PairClient.request({
          identity,
          via: () => PairClient.tcp(address, PairDoor.PAIR_PORTS[0]!),
          path: `${PairDoor.PAIR_PATH}hello`,
          body: {},
        }).pipe(
          Effect.map(({ status, body }) =>
            status === 200
              ? Option.map(decodeInvitation(body), ({ computer }) => ({
                  computer: cleanComputer(computer),
                  address: `${address}:${PairDoor.PAIR_PORTS[0]}`,
                }))
              : Option.none(),
          ),
          Effect.orElseSucceed(() => Option.none<NearbyComputer>()),
        ),
      { concurrency: 8 },
    );
    return found.flatMap(Option.toArray);
  });

  return PairFinder.of({
    announce: Effect.fn("PairFinder.announce")(function* (computer, port) {
      const socket = yield* openSocket;
      yield* bind(socket, 0);
      const message = encodeBeacon({ pairing: PAIRING_PROTOCOL, computer, port });
      return yield* Effect.gen(function* () {
        for (const address of yield* door.addresses) {
          if (!attempt(() => socket.setMulticastInterface(address))) continue;
          yield* Effect.callback<void>((resume) => {
            socket.send(message, group.port, group.address, () => resume(Effect.void));
          });
        }
        yield* Effect.sleep(beacon);
      }).pipe(Effect.forever);
    }, Effect.scoped),
    nearby: (identity, self) =>
      Stream.callback<ReadonlyArray<NearbyComputer>>((queue) =>
        Effect.gen(function* () {
          const heard = new Map<string, { readonly entry: NearbyComputer; until: number }>();
          let last = "";
          const tell = Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            for (const [key, { until }] of heard) if (until <= now) heard.delete(key);
            const list = [...heard.values()].map(({ entry }) => entry);
            const text = list
              .map(
                ({ computer, address }) => `${computer.environmentId} ${address} ${computer.label}`,
              )
              .join("\n");
            if (text === last) return;
            last = text;
            yield* Queue.offer(queue, list);
          });
          const hear = Effect.fnUntraced(function* (
            entry: NearbyComputer,
            lasts: Duration.Duration,
          ) {
            const { environmentId } = entry.computer;
            if (environmentId === self.environmentId) return;
            // Anyone can send another computer's id, so each address stands for itself.
            const key = `${environmentId} ${entry.address}`;
            const source = entry.address.split(":")[0];
            const fromSource = [...heard.values()].filter(
              ({ entry: { address } }) => address.split(":")[0] === source,
            ).length;
            // A device that makes up names cannot push out what was heard before.
            if (
              !heard.has(key) &&
              (heard.size >= MAX_NEARBY || fromSource >= MAX_NEARBY_PER_SOURCE)
            ) {
              return;
            }
            const now = yield* Clock.currentTimeMillis;
            heard.set(key, { entry, until: now + Duration.toMillis(lasts) });
            yield* tell;
          });
          yield* Queue.offer(queue, []);

          const socket = yield* openSocket;
          const messages = yield* Queue.sliding<{ readonly text: string; readonly from: string }>(
            64,
          );
          socket.on("message", (bytes, { address }) => {
            if (bytes.length > MAX_MESSAGE_BYTES || !isPrivateNetworkAddress(address)) return;
            Queue.offerUnsafe(messages, { text: bytes.toString("utf8"), from: address });
          });
          if (yield* bind(socket, group.port)) {
            for (const address of yield* door.addresses) {
              attempt(() => socket.addMembership(group.address, address));
            }
          }
          yield* Stream.fromQueue(messages).pipe(
            Stream.runForEach(({ text, from }) =>
              Option.match(decodeBeacon(text), {
                onNone: () => Effect.void,
                onSome: ({ computer, port }) =>
                  hear(
                    { computer: cleanComputer(computer), address: `${from}:${port}` },
                    Duration.times(beacon, MISSED_BEACONS),
                  ),
              }),
            ),
            Effect.forkScoped,
          );
          yield* tell.pipe(Effect.repeat(Schedule.spaced(beacon)), Effect.forkScoped);
          yield* askTailnet(identity).pipe(
            Effect.flatMap(
              Effect.forEach((entry) => hear(entry, Duration.times(TAILNET_EVERY, 3)), {
                discard: true,
              }),
            ),
            Effect.repeat(Schedule.spaced(TAILNET_EVERY)),
            Effect.forkScoped,
          );
        }),
      ),
  });
});

export const layer = Layer.effect(PairFinder, make);
