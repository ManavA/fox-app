import {
  DESKTOP_SERVICE_ACTIVITY_PATH,
  DesktopServiceActivity,
} from "@t3tools/contracts/desktopBootstrap";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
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

/** A service that cannot say counts as working, because replacing it ends what runs in it. */
export const readServiceActivity = Effect.gen(function* () {
  const primary = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  const config = yield* primary.currentConfig;
  if (Option.isNone(config)) return { working: true };
  const token = yield* (yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth)
    .getBearerToken;
  return yield* HttpClient.execute(
    HttpClientRequest.get(new URL(DESKTOP_SERVICE_ACTIVITY_PATH, config.value.httpBaseUrl)).pipe(
      HttpClientRequest.bearerToken(token),
    ),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(DesktopServiceActivity)),
  );
}).pipe(
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => ({ working: true })),
);
const isWorking = readServiceActivity.pipe(Effect.map(({ working }) => working));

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

  const switchNow = yield* Deferred.make<void>();
  if (yield* isWorking) {
    const dialog = yield* ElectronDialog.ElectronDialog;
    yield* dialog
      .showMessageBox({
        type: "info",
        message: m(msg("Agents are still working in the previous version of Fox")),
        detail: m(
          msg(
            "The background service keeps its previous version or settings until agents and terminal commands are done. Then Fox switches it by itself. Switching now stops what is running.",
          ),
        ),
        buttons: [m(msg("Wait")), m(msg("Switch now"))],
        defaultId: 0,
        cancelId: 0,
      })
      .pipe(
        Effect.flatMap(({ response }) =>
          response === SWITCH_NOW_RESPONSE ? Deferred.succeed(switchNow, undefined) : Effect.void,
        ),
        Effect.forkScoped,
      );
    while (!(yield* Deferred.isDone(switchNow)) && (yield* isWorking)) {
      yield* Deferred.await(switchNow).pipe(Effect.timeoutOption(ACTIVITY_POLL_INTERVAL));
    }
  }
  yield* service.reconcile({ check: false });
}).pipe(
  Effect.catch((error) =>
    Effect.logWarning("Could not move the background service to this version of Fox.", {
      error: error.message,
    }),
  ),
  Effect.scoped,
  Effect.withSpan("desktop.replaceOutdatedService"),
);
