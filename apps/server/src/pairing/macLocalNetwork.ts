import * as NodeNet from "node:net";
import type * as NodeOS from "node:os";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** macOS answers for itself at once. A computer that is off takes longer, or fails another way. */
const AT_ONCE_MS = 100;
const TRY_MS = 500;
/** macOS 15, the first with this permission. */
const FIRST_DARWIN = 24;

/** How a connection went: the error's code, or null when it was made. */
export interface Try {
  readonly code: string | null;
  readonly ms: number;
}

const attemptTcp = Effect.fn("macLocalNetwork.attempt")(function* (address: string, port: number) {
  const started = yield* Clock.currentTimeMillis;
  const code = yield* Effect.callback<string | null>((resume) => {
    const socket = NodeNet.connect({ host: address, port });
    socket.once("connect", () => resume(Effect.succeed(null)));
    socket.on("error", (error: NodeJS.ErrnoException) => resume(Effect.succeed(error.code ?? "")));
    socket.setTimeout(TRY_MS, () => resume(Effect.succeed("ETIMEDOUT")));
    return Effect.sync(() => socket.destroy());
  });
  return { code, ms: (yield* Clock.currentTimeMillis) - started } satisfies Try;
});

const toNumber = (address: string) =>
  address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
const toAddress = (value: number) =>
  [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");

/** The Wi-Fi and Ethernet networks of a Mac. The permission covers no VPN. */
const localNetworks = (interfaces: ReturnType<typeof NodeOS.networkInterfaces>) =>
  Object.entries(interfaces).flatMap(([name, entries]) =>
    /^en\d+$/.test(name)
      ? (entries ?? []).flatMap(({ family, address, netmask }) => {
          if (family !== "IPv4") return [];
          const size = 2 ** 32 - toNumber(netmask);
          return [{ own: address, size, base: Math.floor(toNumber(address) / size) * size }];
        })
      : [],
  );

/**
 * Whether macOS seems to refuse this program its local network. Nothing tells it for sure: the sign
 * is that the computer and another address of the same network both fail at once as unreachable.
 */
export const blocksLocalNetwork = Effect.fn("macLocalNetwork.blocks")(function* (input: {
  readonly platform: NodeJS.Platform;
  readonly release: string;
  readonly interfaces: ReturnType<typeof NodeOS.networkInterfaces>;
  /** `address:port` of the computer that could not be reached. */
  readonly addresses: ReadonlyArray<string>;
  readonly attempt: (address: string, port: number) => Effect.Effect<Try>;
}) {
  if (input.platform !== "darwin" || Number.parseInt(input.release, 10) < FIRST_DARWIN) {
    return false;
  }
  const networks = localNetworks(input.interfaces);
  const near = input.addresses.flatMap((entry) => {
    const [address = "", port] = entry.split(":");
    const value = toNumber(address);
    const network = networks.find(({ base, size }) => value >= base && value < base + size);
    return network === undefined ? [] : [{ address, port: Number(port), network }];
  })[0];
  if (near === undefined) return false;
  const { address, port, network } = near;
  // Mostly the router.
  const other = [1, 2, 3]
    .filter((host) => host < network.size - 1)
    .map((host) => toAddress(network.base + host))
    .find((candidate) => candidate !== address && candidate !== network.own);
  if (other === undefined) return false;
  const refused = (to: string) =>
    Effect.map(
      input.attempt(to, port),
      ({ code, ms }) => code === "EHOSTUNREACH" && ms <= AT_ONCE_MS,
    );
  return (yield* refused(address)) && (yield* refused(other));
});

/** Asked after none of these addresses answered. */
export class MacLocalNetwork extends Context.Reference<
  (addresses: ReadonlyArray<string>) => Effect.Effect<boolean>
>("t3/pairing/MacLocalNetwork", {
  defaultValue: () =>
    Effect.fnUntraced(function* (addresses) {
      return yield* blocksLocalNetwork({
        platform: yield* HostProcess.Platform,
        release: yield* HostProcess.KernelRelease,
        interfaces: (yield* HostProcess.NetworkInterfaces)(),
        addresses,
        attempt: attemptTcp,
      });
    }),
}) {}
