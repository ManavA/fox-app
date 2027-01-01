import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthDiagnosticsReadScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { DASHBOARD_PATH, dashboardRoute } from "./dashboard.ts";
import { DashboardHandoff, dashboardHandoffLayer } from "./dashboardHandoff.ts";

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(dashboardHandoffLayer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fox-control-auth-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(authLayer)("Control Fox dashboard", (it) => {
  it.effect("only loads dashboard data for a session with read access", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const clock = yield* Clock.Clock;
      const handoff = yield* DashboardHandoff;
      let reads = 0;
      const empty = { total: 0, items: [] };
      const route = dashboardRoute(() =>
        Effect.sync(() => {
          reads += 1;
          return {
            overview: {
              cursor: "overview",
              changed: true,
              changedSections: ["running"] as const,
              sections: {
                running: {
                  total: 1,
                  items: [
                    {
                      id: "one",
                      kind: "thread" as const,
                      status: "running",
                      title: "Private chat",
                      updatedAt: "2026-12-30T10:00:00.000Z",
                    },
                  ],
                },
                needsPerson: empty,
                finished: empty,
                upcoming: empty,
                pullRequests: empty,
                pausedWorkflows: empty,
              },
            },
          };
        }),
      ).pipe(
        HttpRouter.provideRequest(
          Layer.mergeAll(
            Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth),
            Layer.succeed(Clock.Clock, clock),
            Layer.succeed(DashboardHandoff, handoff),
          ),
        ),
      );
      const { handler } = yield* Effect.acquireRelease(
        Effect.sync(() => HttpRouter.toWebHandler(route, { disableLogger: true })),
        ({ dispose }) => Effect.promise(dispose),
      );
      const url = "https://fox.example" + DASHBOARD_PATH;
      const request = (method: string, authorization?: string, site?: string) =>
        Effect.promise(() =>
          handler(
            new Request(url, {
              method,
              headers: {
                ...(authorization === undefined ? {} : { authorization }),
                ...(site === undefined ? {} : { "sec-fetch-site": site }),
              },
            }),
          ),
        );
      const unlinked = yield* request("GET");
      expect(unlinked.status).toBe(401);
      expect(yield* Effect.promise(() => unlinked.text())).not.toContain("Private chat");

      const other = yield* auth.issueSession({ scopes: [AuthDiagnosticsReadScope] });
      const denied = yield* request("GET", `Bearer ${other.token}`);
      expect(denied.status).toBe(403);
      expect(yield* Effect.promise(() => denied.text())).not.toContain("Private chat");

      const reader = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
      const read = yield* request("GET", `Bearer ${reader.token}`);
      expect(read.status).toBe(200);
      expect(read.headers.get("cache-control")).toContain("no-store");
      expect(read.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(yield* Effect.promise(() => read.text())).toContain("Private chat");

      const foreign = yield* request("GET", `Bearer ${reader.token}`, "cross-site");
      expect(foreign.status).toBe(403);

      const write = yield* request("POST", `Bearer ${reader.token}`);
      expect(write.ok).toBe(false);
      expect(reads).toBe(1);
    }).pipe(Effect.scoped),
  );
});
