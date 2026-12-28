import type { PhoneAlertAddress, TailscaleSignIn } from "@t3tools/contracts/phoneAlerts";
import * as NetService from "@t3tools/shared/Net";
import {
  buildTailscaleHttpsBaseUrl,
  MayUseTailscaleApp,
  probeTailscaleHttpsEndpoint,
  readTailscaleServeRootHolder,
  readTailscaleServeRoutesTo,
  readTailscaleStatus,
  signInToTailscale,
} from "@t3tools/tailscale";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";

/** The HTTPS ports Tailscale also offers when another app holds the first one. */
const SERVE_PORTS = [443, 8443, 10_000];

export class PhoneAddress extends Context.Service<
  PhoneAddress,
  {
    /** The HTTPS address that reaches this server from a phone, or the first thing missing for it. */
    readonly resolve: Effect.Effect<PhoneAlertAddress>;
    readonly signIn: Stream.Stream<TailscaleSignIn>;
  }
>()("t3/phoneAlerts/PhoneAddress") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const context = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient | NetService.NetService
  >();
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const target = { host: "127.0.0.1", port: config.port };

  const freeServePort = Effect.gen(function* () {
    for (const port of SERVE_PORTS) {
      const holder = yield* readTailscaleServeRootHolder(port, target);
      if (holder !== "other") return port;
    }
    return SERVE_PORTS[0]!;
  }).pipe(Effect.orElseSucceed(() => SERVE_PORTS[0]!));

  const missing = (
    state: Exclude<PhoneAlertAddress["state"], "ready">,
    servePort = SERVE_PORTS[0]!,
    waitsFor: "sign-in" | "approval" | null = null,
  ): PhoneAlertAddress => ({
    state,
    servePort,
    ...(waitsFor === null ? {} : { waitsFor }),
    command: `tailscale serve --bg ${servePort === 443 ? "" : `--https=${servePort} `}${config.port}`,
  });

  const resolve = Effect.gen(function* () {
    const status = yield* readTailscaleStatus;
    if (status.running === false || status.magicDnsName === null) {
      return missing("tailscale-off", undefined, status.waitsFor);
    }
    const { magicDnsName } = status;
    const routes = yield* readTailscaleServeRoutesTo(target).pipe(Effect.orElseSucceed(() => []));
    for (const route of routes) {
      if (route.mount !== "/" || route.owner?.startsWith("svc:")) continue;
      const url = buildTailscaleHttpsBaseUrl({ magicDnsName, servePort: route.servePort });
      if (yield* probeTailscaleHttpsEndpoint({ baseUrl: url, environmentId })) {
        return { state: "ready", url } satisfies PhoneAlertAddress;
      }
    }
    if (status.httpsServeEnabled === false) return missing("no-certificates");
    return missing("not-shared", yield* freeServePort);
  }).pipe(
    Effect.catchTags({
      TailscaleCommandSpawnError: () => Effect.succeed(missing("no-tailscale")),
    }),
    Effect.orElseSucceed(() => missing("tailscale-off")),
    Effect.provideService(MayUseTailscaleApp, true),
    Effect.provide(context),
    Effect.withSpan("PhoneAddress.resolve"),
  );

  return PhoneAddress.of({
    resolve,
    signIn: signInToTailscale.pipe(
      Stream.provideService(MayUseTailscaleApp, true),
      Stream.provide(context),
    ),
  });
});

export const layer = Layer.effect(PhoneAddress, make);
