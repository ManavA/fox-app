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

it.effect(
  "tells the person that agents work and replaces the service only when they are done",
  () =>
    Effect.gen(function* () {
      const answers = yield* Queue.unbounded<boolean>();
      const asked = yield* Queue.unbounded<void>();
      const events: string[] = [];
      const layer = Layer.mergeAll(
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
            Effect.sync(() => {
              events.push("told");
              return { response: 0, checkboxChecked: false };
            }),
        } as unknown as ElectronDialog.ElectronDialog["Service"]),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Queue.offer(asked, undefined).pipe(
              Effect.andThen(Queue.take(answers)),
              Effect.map((working) =>
                HttpClientResponse.fromWeb(request, Response.json({ working })),
              ),
            ),
          ),
        ),
      );
      const fiber = yield* replaceOutdatedService.pipe(Effect.provide(layer), Effect.forkChild);
      yield* Queue.take(asked);
      yield* Queue.offerAll(answers, [true, true]);
      yield* Queue.take(asked);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.take(asked);
      assert.deepEqual(events, ["check", "told"]);
      yield* Queue.offer(answers, false);
      yield* Fiber.join(fiber);
      assert.deepEqual(events, ["check", "told", "replace"]);
    }),
);
