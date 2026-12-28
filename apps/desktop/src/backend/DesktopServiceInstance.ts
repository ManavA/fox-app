import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";

import * as DesktopBackendConfiguration from "./DesktopBackendConfiguration.ts";
import type {
  BackendInstanceSpec,
  DesktopBackendInstance,
  DesktopBackendStartConfig,
} from "./DesktopBackendManager.ts";
import * as DesktopBackgroundService from "./DesktopBackgroundService.ts";

interface JoinState {
  readonly wanted: boolean;
  readonly ready: boolean;
  readonly pid: Option.Option<number>;
  readonly config: Option.Option<DesktopBackendStartConfig>;
}

const DISCONNECTED: JoinState = {
  wanted: false,
  ready: false,
  pid: Option.none(),
  config: Option.none(),
};

/** The background service as a backend of this app. Stopping it only disconnects. */
export const makeServiceInstance = Effect.fn("desktop.serviceInstance.make")(function* (
  spec: Pick<BackendInstanceSpec, "id" | "label" | "onReady" | "onShutdown"> & {
    /** The service has to be installed or started first, which can take a minute. */
    readonly onPreparing: Effect.Effect<void>;
    readonly onFailed: (
      error: DesktopBackgroundService.DesktopBackgroundServiceError,
    ) => Effect.Effect<void>;
  },
) {
  const service = yield* DesktopBackgroundService.DesktopBackgroundService;
  const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
  const httpClient = yield* HttpClient.HttpClient;
  const scope = yield* Scope.Scope;
  const state = yield* SubscriptionRef.make(DISCONNECTED);
  const connection = yield* Ref.make(Option.none<Fiber.Fiber<void>>());

  const connect = Effect.suspend(() => {
    let installed = false;
    return Effect.gen(function* () {
      if (Option.isNone(yield* service.running)) {
        yield* spec.onPreparing;
        installed = (yield* service.reconcile({ check: false })) === "installed";
      }
      const { pid, port } = yield* service.awaitRunning;
      yield* configuration.useBootstrapSecret(yield* service.secret);
      const resolved = yield* configuration.resolvePrimary.pipe(
        Effect.mapError(
          (cause) =>
            new DesktopBackgroundService.DesktopBackgroundServiceError({
              detail: cause.message,
              cause,
            }),
        ),
      );
      const httpBaseUrl = new URL(resolved.httpBaseUrl);
      httpBaseUrl.port = String(port);
      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        pid: Option.some(pid),
        config: Option.some({ ...resolved, httpBaseUrl }),
      }));
      yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl: httpBaseUrl.href }).pipe(
        Effect.provideService(HttpClient.HttpClient, httpClient),
        // oxlint-disable-next-line t3code/no-unbounded-retry -- the service owns the data folder, so it answers or stop interrupts this
        Effect.retry(Schedule.spaced("250 millis")),
        Effect.orDie,
      );
      yield* SubscriptionRef.update(state, (current) => ({ ...current, ready: true }));
      yield* spec.onReady?.(httpBaseUrl, pid) ?? Effect.void;
    }).pipe(
      Effect.catch((error) =>
        (installed ? service.remove.pipe(Effect.ignore) : Effect.void).pipe(
          Effect.andThen(SubscriptionRef.set(state, DISCONNECTED)),
          Effect.andThen(Ref.set(service.joined, false)),
          Effect.andThen(spec.onFailed(error)),
        ),
      ),
    );
  });

  const start = Effect.gen(function* () {
    if ((yield* SubscriptionRef.get(state)).wanted) return;
    yield* SubscriptionRef.update(state, (current) => ({ ...current, wanted: true }));
    yield* Ref.set(service.joined, true);
    yield* Ref.set(
      connection,
      Option.some(yield* Effect.forkIn(connect, scope, { startImmediately: true })),
    );
  }).pipe(Effect.withSpan("desktop.serviceInstance.start"));

  const stop = Effect.fn("desktop.serviceInstance.stop")(function* () {
    const fiber = yield* Ref.getAndSet(connection, Option.none());
    if (Option.isSome(fiber)) yield* Fiber.interrupt(fiber.value);
    const { ready } = yield* SubscriptionRef.getAndSet(state, DISCONNECTED);
    if (ready) yield* spec.onShutdown?.() ?? Effect.void;
  });

  return {
    id: spec.id,
    label: spec.label,
    start,
    stop,
    currentConfig: Effect.map(SubscriptionRef.get(state), ({ config }) => config),
    snapshot: Effect.map(SubscriptionRef.get(state), ({ wanted, ready, pid }) => ({
      desiredRunning: wanted,
      ready,
      activePid: pid,
      restartAttempt: 0,
      restartScheduled: false,
    })),
    waitForReady: (timeout) =>
      SubscriptionRef.changes(state).pipe(
        Stream.filter(({ ready, wanted }) => ready || !wanted),
        Stream.map(({ ready }) => ready),
        Stream.runHead,
        Effect.timeoutOption(timeout),
        Effect.map((result) => Option.getOrElse(Option.flatten(result), () => false)),
      ),
  } satisfies DesktopBackendInstance;
});
