import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopBackendPool from "./DesktopBackendPool.ts";
import * as DesktopBackgroundService from "./DesktopBackgroundService.ts";
import * as DesktopLocalEnvironmentAuth from "./DesktopLocalEnvironmentAuth.ts";
import { replaceOutdatedService } from "./DesktopServiceReplacement.ts";
import * as DesktopWaitingSwitch from "./DesktopWaitingSwitch.ts";

const chat = { kind: "chat" as const, title: "Fix the login" };

it.effect.each([
  { title: "replaces a working service only after its work ends", first: 409, now: false },
  { title: "replaces a working service at once when the person asks", first: 409, now: true },
  { title: "never replaces an older service by itself", first: 404, now: true },
])("$title", ({ first, now }) =>
  Effect.gen(function* () {
    const answers = yield* Queue.unbounded<number>();
    const events: string[] = [];
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "fox-replacement-" });
    const primary = {
      id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
      waitForReady: () => Effect.succeed(true),
      currentConfig: Effect.succeedSome({ httpBaseUrl: new URL("http://127.0.0.1:45123") }),
    };
    const layer = DesktopWaitingSwitch.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            stateDir,
            path: yield* Path.Path,
            appVersion: "2.0.0",
          } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
          Layer.succeed(DesktopBackgroundService.DesktopBackgroundService, {
            joined: yield* Ref.make(true),
            whileJoined: (operation: Effect.Effect<void>) => operation,
            reconcile: ({ check }: { readonly check: boolean }) =>
              Effect.sync(() => {
                events.push(check ? "check" : "replace");
                return check ? "outdated" : "installed";
              }),
          } as unknown as DesktopBackgroundService.DesktopBackgroundService["Service"]),
          Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
            primary: Effect.succeed(primary),
          } as unknown as DesktopBackendPool.DesktopBackendPool["Service"]),
          Layer.succeed(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
            getBearerToken: Effect.succeed("token"),
          } as unknown as DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth["Service"]),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              if (request.method === "DELETE") {
                return Effect.sync(() => {
                  events.push("release");
                  return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
                });
              }
              return Queue.take(answers).pipe(
                Effect.map((status) =>
                  HttpClientResponse.fromWeb(
                    request,
                    status === 409
                      ? Response.json({ working: true, blockers: [chat] }, { status })
                      : new Response(null, { status }),
                  ),
                ),
              );
            }),
          ),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const waiting = yield* DesktopWaitingSwitch.DesktopWaitingSwitch;
      yield* Queue.offer(answers, first);
      const fiber = yield* Effect.forkChild(replaceOutdatedService);
      const shown = yield* SubscriptionRef.changes(waiting.state).pipe(
        Stream.filter(Option.isSome),
        Stream.runHead,
        Effect.map(Option.flatten),
        Effect.map(Option.getOrThrow),
      );
      assert.deepEqual(events, ["check", "release"]);
      if (first === 404) {
        assert.isTrue(shown.needsPerson);
        yield* TestClock.adjust("2 days");
      } else {
        assert.deepEqual(shown.blockers, [chat]);
      }
      assert.deepEqual(events, ["check", "release"]);
      if (now) {
        yield* waiting.switchNow;
      } else {
        yield* Queue.offer(answers, 204);
        yield* TestClock.adjust("30 seconds");
      }
      yield* Fiber.join(fiber);
      assert.deepEqual(events.slice(2), now ? ["replace"] : ["replace", "release"]);
      assert.isTrue(Option.isNone(yield* SubscriptionRef.get(waiting.state)));
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(NodeServices.layer)),
);
