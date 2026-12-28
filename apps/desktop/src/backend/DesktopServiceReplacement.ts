import {
  DESKTOP_HANDOFF_HEADER,
  DESKTOP_SERVICE_ACTIVITY_PATH,
  DesktopServiceActivity,
} from "@t3tools/contracts/desktopBootstrap";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { msg } from "gt-i18n";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopBackendPool from "./DesktopBackendPool.ts";
import * as DesktopBackgroundService from "./DesktopBackgroundService.ts";
import * as DesktopLocalEnvironmentAuth from "./DesktopLocalEnvironmentAuth.ts";

const ACTIVITY_POLL_INTERVAL = Duration.seconds(30);
const SWITCH_NOW_RESPONSE = 1;

const serviceActivityRequest = Effect.gen(function* () {
  const primary = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  const config = yield* primary.currentConfig;
  if (Option.isNone(config)) return Option.none();
  const token = yield* (yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth)
    .getBearerToken;
  const url = new URL(DESKTOP_SERVICE_ACTIVITY_PATH, config.value.httpBaseUrl);
  return Option.some((method: "GET" | "POST" | "DELETE") =>
    HttpClientRequest.make(method)(url).pipe(HttpClientRequest.bearerToken(token)),
  );
});

export const readServiceActivity = Effect.gen(function* () {
  const request = yield* serviceActivityRequest;
  if (Option.isNone(request)) return { working: true };
  return yield* HttpClient.execute(request.value("GET")).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(DesktopServiceActivity)),
  );
}).pipe(
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => ({ working: true })),
);

export const withIdleServer = Effect.fn("desktop.withIdleServer")(function* <A, E, R>(
  operation: Effect.Effect<A, E, R>,
) {
  const request = yield* serviceActivityRequest.pipe(
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(Option.none),
  );
  if (Option.isNone(request)) return "busy" as const;
  const send = request.value;
  const id = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  const signal = (method: "POST" | "DELETE") =>
    HttpClient.execute(
      send(method).pipe(HttpClientRequest.setHeader(DESKTOP_HANDOFF_HEADER, id)),
    ).pipe(Effect.timeout("2 seconds"));
  return yield* Effect.gen(function* () {
    const status = yield* signal("POST").pipe(
      Effect.map((response) => response.status),
      Effect.orElseSucceed(() => 0),
    );
    if (status === 404 || status === 405) return "unsupported" as const;
    if (status !== 204) return "busy" as const;
    yield* operation;
    return "switched" as const;
  }).pipe(Effect.ensuring(signal("DELETE").pipe(Effect.interruptible, Effect.ignore)));
});

/**
 * The service keeps the build and settings it started with while Fox is updated or changed. Moves
 * it to this app's once nothing works in it, and says so while it has to wait.
 */
export const replaceOutdatedService = Effect.gen(function* () {
  const service = yield* DesktopBackgroundService.DesktopBackgroundService;
  if (!(yield* Ref.get(service.joined))) return;
  const primary = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  if (!(yield* primary.waitForReady(Duration.infinity))) return;
  if ((yield* service.reconcile({ check: true })) !== "outdated") return;

  const replace = service.reconcile({ check: false });
  const attempt = yield* withIdleServer(replace);
  if (attempt === "switched") return;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const options: Electron.MessageBoxOptions = {
    type: "info",
    message:
      attempt === "unsupported"
        ? m(msg("Switch to this version of Fox?"))
        : m(msg("Fox is waiting to switch versions")),
    detail: m(
      msg(
        "Close open terminals and let agents finish before switching. Switching now stops running work.",
      ),
    ),
    buttons: [
      attempt === "unsupported" ? m(msg("Keep working")) : m(msg("Wait")),
      m(msg("Switch now")),
    ],
    defaultId: 0,
    cancelId: 0,
  };
  if (attempt === "unsupported") {
    const { response } = yield* dialog.showMessageBox(options);
    if (response === SWITCH_NOW_RESPONSE) yield* replace;
    return;
  }
  const switchNow = yield* Deferred.make<void>();
  yield* dialog.showMessageBox(options).pipe(
    Effect.flatMap(({ response }) =>
      response === SWITCH_NOW_RESPONSE ? Deferred.succeed(switchNow, undefined) : Effect.void,
    ),
    Effect.forkScoped,
  );
  while (!(yield* Deferred.isDone(switchNow))) {
    yield* Deferred.await(switchNow).pipe(Effect.timeoutOption(ACTIVITY_POLL_INTERVAL));
    if (!(yield* Deferred.isDone(switchNow)) && (yield* withIdleServer(replace)) !== "busy") return;
  }
  yield* replace;
}).pipe(
  Effect.catch((error) =>
    Effect.logWarning("Could not move the background service to this version of Fox.", {
      error: error.message,
    }),
  ),
  Effect.scoped,
  Effect.withSpan("desktop.replaceOutdatedService"),
);
