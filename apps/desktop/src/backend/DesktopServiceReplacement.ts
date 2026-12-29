import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopBackendPool from "./DesktopBackendPool.ts";
import * as DesktopBackgroundService from "./DesktopBackgroundService.ts";
import { type ServerWorkServices, withIdleServers } from "./DesktopServerWork.ts";
import * as DesktopWaitingSwitch from "./DesktopWaitingSwitch.ts";

const logReplacementError = (error: { readonly message: string }) =>
  Effect.logWarning("Could not move the background service to this version of Fox.", {
    error: error.message,
  });

/**
 * The service keeps the build and settings it started with while Fox is updated or changed. Moves
 * it to this app's once nothing works in it.
 */
export const replaceOutdatedService = Effect.gen(function* () {
  const service = yield* DesktopBackgroundService.DesktopBackgroundService;
  if (!(yield* Ref.get(service.joined))) return;
  const primary = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  if (!(yield* primary.waitForReady(Duration.infinity))) return;
  if ((yield* service.reconcile({ check: true })) !== "outdated") return;

  const replace = service
    .whileJoined(service.reconcile({ check: false }).pipe(Effect.asVoid))
    .pipe(Effect.catch(logReplacementError));
  const context = yield* Effect.context<ServerWorkServices>();
  const attempt = Effect.gen(function* () {
    // Computer control ended the service meanwhile, so nothing is left to replace.
    if (!(yield* Ref.get(service.joined))) return { outcome: "switched" } as const;
    return yield* withIdleServers([primary], replace).pipe(Effect.provideContext(context));
  });
  const first = yield* attempt;
  if (first.outcome === "switched") return;
  const { appVersion } = yield* DesktopEnvironment.DesktopEnvironment;
  yield* (yield* DesktopWaitingSwitch.DesktopWaitingSwitch).wait({
    target: "service",
    key: `service ${appVersion}`,
    first,
    attempt,
    now: replace,
  });
}).pipe(
  Effect.catch(logReplacementError),
  Effect.scoped,
  Effect.withSpan("desktop.replaceOutdatedService"),
);
