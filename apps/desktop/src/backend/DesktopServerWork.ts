import { bootstrapRemoteBearerSession } from "@t3tools/client-runtime/authorization";
import {
  DESKTOP_HANDOFF_GAP_PARAM,
  DESKTOP_HANDOFF_HEADER,
  type DesktopHandoffGap,
  DESKTOP_SERVICE_ACTIVITY_PATH,
  DesktopServiceActivity,
  type RunningWork,
} from "@t3tools/contracts/desktopBootstrap";
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ComputerName from "../app/ComputerName.ts";
import * as DesktopBackendPool from "./DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "./DesktopLocalEnvironmentAuth.ts";

export type IdleAttempt =
  | { readonly outcome: "switched" }
  | { readonly outcome: "busy" | "unsupported"; readonly blockers: ReadonlyArray<RunningWork> };

const UNKNOWN_WORK: ReadonlyArray<RunningWork> = [{ kind: "unknown", title: "" }];

const bearerTokenFor = Effect.fn("desktop.serverWork.bearerToken")(function* (
  instance: DesktopBackendPool.DesktopBackendInstance,
) {
  if (instance.id === DesktopBackendPool.PRIMARY_INSTANCE_ID) {
    return Option.some(
      yield* (yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth).getBearerToken,
    );
  }
  const config = yield* instance.currentConfig;
  if (Option.isNone(config)) return Option.none<string>();
  const { httpBaseUrl, bootstrap } = config.value;
  const credential =
    bootstrap.desktopBootstrapSecret === undefined
      ? bootstrap.desktopBootstrapToken
      : yield* currentDesktopBootstrapToken(
          bootstrap.desktopBootstrapSecret,
          yield* Clock.currentTimeMillis,
        );
  if (!credential) return Option.none<string>();
  const session = yield* bootstrapRemoteBearerSession({
    httpBaseUrl: httpBaseUrl.href,
    credential,
    clientMetadata: {
      label: ComputerName.clientLabel((yield* ComputerName.ComputerName).current),
      deviceType: "desktop",
    },
  });
  return Option.some(session.access_token);
});

const activityRequest = Effect.fn("desktop.serverWork.request")(
  function* (instance: DesktopBackendPool.DesktopBackendInstance) {
    const config = yield* instance.currentConfig;
    if (Option.isNone(config)) return Option.none();
    const token = yield* bearerTokenFor(instance);
    if (Option.isNone(token)) return Option.none();
    const url = new URL(DESKTOP_SERVICE_ACTIVITY_PATH, config.value.httpBaseUrl);
    return Option.some((method: "GET" | "POST" | "DELETE") =>
      HttpClientRequest.make(method)(url).pipe(HttpClientRequest.bearerToken(token.value)),
    );
  },
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(Option.none),
);

export const readServiceActivity = Effect.gen(function* () {
  const primary = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  const request = yield* activityRequest(primary);
  if (Option.isNone(request)) return { working: true };
  return yield* HttpClient.execute(request.value("GET")).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(DesktopServiceActivity)),
  );
}).pipe(
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => ({ working: true })),
);

/** Holds back new work in one server and runs `operation` if nothing runs there. */
const withIdleServer = Effect.fn("desktop.withIdleServer")(function* <E, R>(
  instance: DesktopBackendPool.DesktopBackendInstance,
  operation: Effect.Effect<IdleAttempt, E, R>,
  gap: DesktopHandoffGap | undefined,
) {
  const busy = (blockers: ReadonlyArray<RunningWork>): IdleAttempt => ({
    outcome: "busy",
    blockers,
  });
  const request = yield* activityRequest(instance);
  if (Option.isNone(request)) return busy(UNKNOWN_WORK);
  const send = request.value;
  const id = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  const signal = (method: "POST" | "DELETE") =>
    HttpClient.execute(
      send(method).pipe(
        HttpClientRequest.setHeader(DESKTOP_HANDOFF_HEADER, id),
        gap === undefined
          ? (request) => request
          : HttpClientRequest.setUrlParam(DESKTOP_HANDOFF_GAP_PARAM, gap),
      ),
    ).pipe(Effect.timeout("2 seconds"));
  return yield* Effect.gen(function* () {
    const response = yield* signal("POST").pipe(Effect.option);
    if (Option.isNone(response)) return busy(UNKNOWN_WORK);
    const { status } = response.value;
    if (status === 404 || status === 405) {
      const unsupported: IdleAttempt = { outcome: "unsupported", blockers: UNKNOWN_WORK };
      return unsupported;
    }
    if (status === 204) return yield* operation;
    return yield* HttpClientResponse.schemaBodyJson(DesktopServiceActivity)(response.value).pipe(
      Effect.map((activity) => busy(activity.blockers ?? UNKNOWN_WORK)),
      Effect.orElseSucceed(() => busy(UNKNOWN_WORK)),
    );
  }).pipe(Effect.ensuring(signal("DELETE").pipe(Effect.interruptible, Effect.ignore)));
});

export type ServerWorkServices =
  | DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth
  | HttpClient.HttpClient
  | Mac.Mac
  | SecureRandom.SecureRandom;

/** Runs `operation` only while nothing runs in any of `instances`, which take no new work then. */
export const withIdleServers = <E, R>(
  instances: ReadonlyArray<DesktopBackendPool.DesktopBackendInstance>,
  operation: Effect.Effect<unknown, E, R>,
  gap?: DesktopHandoffGap,
): Effect.Effect<IdleAttempt, E, R | ServerWorkServices> => {
  const [instance, ...rest] = instances;
  return instance === undefined
    ? operation.pipe(Effect.as({ outcome: "switched" }))
    : withIdleServer(instance, withIdleServers(rest, operation, gap), gap);
};
