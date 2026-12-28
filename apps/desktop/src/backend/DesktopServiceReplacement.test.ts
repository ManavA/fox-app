import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as DesktopBackendPool from "./DesktopBackendPool.ts";
import * as DesktopBackgroundService from "./DesktopBackgroundService.ts";
import * as DesktopLocalEnvironmentAuth from "./DesktopLocalEnvironmentAuth.ts";
import { replaceOutdatedService } from "./DesktopServiceReplacement.ts";

it.effect.each([
  {
    title: "releases a busy reservation and replaces only after reserving an idle server",
    legacy: false,
  },
  { title: "leaves an older service running when the user declines to switch", legacy: true },
])("$title", ({ legacy }) =>
  Effect.gen(function* () {
    const answers = yield* Queue.unbounded<number>();
    const shown = yield* Queue.unbounded<void>();
    const asked = yield* Queue.unbounded<void>();
    const events: string[] = [];
    const layer = Layer.mergeAll(
      NodeCrypto.layerSecureRandom,
      Layer.succeed(DesktopBackgroundService.DesktopBackgroundService, {
        joined: yield* Ref.make(true),
        reconcile: ({ check }: { readonly check: boolean }) =>
          Effect.sync(() => {
            events.push(check ? "check" : "replace");
            return check ? "outdated" : "installed";
          }),
      } as unknown as DesktopBackgroundService.DesktopBackgroundService["Service"]),
      Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
        primary: Effect.succeed({
          waitForReady: () => Effect.succeed(true),
          currentConfig: Effect.succeedSome({ httpBaseUrl: new URL("http://127.0.0.1:45123") }),
        }),
      } as unknown as DesktopBackendPool.DesktopBackendPool["Service"]),
      Layer.succeed(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
        getBearerToken: Effect.succeed("token"),
      } as unknown as DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth["Service"]),
      Layer.succeed(ElectronDialog.ElectronDialog, {
        showMessageBox: () =>
          Effect.sync(() => events.push("told")).pipe(
            Effect.andThen(Queue.offer(shown, undefined)),
            Effect.as({ response: 0, checkboxChecked: false }),
          ),
      } as unknown as ElectronDialog.ElectronDialog["Service"]),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          if (request.method === "DELETE") {
            return Effect.sync(() => {
              events.push("release");
              return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
            });
          }
          assert.equal(request.method, "POST");
          return Queue.offer(asked, undefined).pipe(
            Effect.andThen(Queue.take(answers)),
            Effect.map((status) =>
              HttpClientResponse.fromWeb(request, new Response(null, { status })),
            ),
          );
        }),
      ),
    );
    const fiber = yield* replaceOutdatedService.pipe(Effect.provide(layer), Effect.forkChild);
    yield* Queue.take(asked);
    yield* Queue.offer(answers, legacy ? 404 : 409);
    yield* Queue.take(shown);
    assert.deepEqual(events, ["check", "release", "told"]);
    if (legacy) {
      yield* Fiber.join(fiber);
      return;
    }
    yield* TestClock.adjust("30 seconds");
    yield* Queue.take(asked);
    yield* Queue.offer(answers, 204);
    yield* Fiber.join(fiber);
    assert.deepEqual(events, ["check", "release", "told", "replace", "release"]);
  }),
);
