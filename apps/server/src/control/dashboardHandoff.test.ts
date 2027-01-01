import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as TestClock from "effect/testing/TestClock";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerConfig from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { dashboardRoute } from "./dashboard.ts";
import { dashboardHandoffLayer, dashboardHandoffRoutes } from "./dashboardHandoff.ts";

const secret = "desktop-test-secret";
const environmentId = EnvironmentId.make("test-environment");
const config = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.map(ServerConfig.ServerConfig, (value) => ({
    ...value,
    mode: "desktop" as const,
    desktopBootstrapSecret: secret,
  })),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "fox-dashboard-handoff-" })));

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
);
const empty = { total: 0, items: [] };
const dashboard = dashboardRoute(() =>
  Effect.succeed({
    overview: {
      cursor: "overview",
      changed: true,
      changedSections: ["running"],
      sections: {
        running: {
          total: 1,
          items: [
            {
              id: "one",
              kind: "thread",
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
  }),
);

it.effect("issues a short-lived handoff for the selected desktop and redeems it once", () =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(
        Layer.merge(dashboardHandoffRoutes, dashboard).pipe(
          HttpRouter.provideRequest(dashboardHandoffLayer),
        ),
        { disableListenLog: true, disableLogger: true },
      ).pipe(
        Layer.provideMerge(authLayer),
        Layer.provide(config),
        Layer.provide(
          Layer.succeed(ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const address = Context.get(services, HttpServer.HttpServer).address;
    const path = "/api/control/dashboard/handoff";
    const base = HttpServer.formatAddress(address);
    const fetch = yield* FetchHttpClient.Fetch;
    const proof = yield* currentDesktopBootstrapToken(secret, yield* Clock.currentTimeMillis);
    const begin = (
      authorization = proof,
      selected = environmentId,
      headers?: Record<string, string>,
    ) =>
      Effect.promise(() =>
        fetch(base + path, {
          method: "POST",
          headers: {
            authorization: `Bearer ${authorization}`,
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify({ environmentId: selected, hidePrivateDetails: true }),
        }),
      );
    const redeem = (ticket: string) =>
      Effect.promise(() => fetch(`${base}${path}?ticket=${ticket}`, { redirect: "manual" }));

    expect((yield* begin("normal-bearer")).status).toBe(403);
    expect((yield* begin(proof, EnvironmentId.make("remote-env"))).status).toBe(403);
    expect((yield* begin(proof, environmentId, { "x-forwarded-for": "192.168.1.20" })).status).toBe(
      403,
    );

    const issued = yield* begin();
    expect(issued.status).toBe(200);
    const { ticket } = (yield* Effect.promise(() => issued.json())) as { ticket: string };
    const race = yield* Effect.all([redeem(ticket), redeem(ticket)], { concurrency: "unbounded" });
    expect(race.map(({ status }) => status).sort()).toEqual([303, 403]);
    const redirect = race.find(({ status }) => status === 303);
    expect(redirect?.headers.get("location")).toBe("/api/control/dashboard?private=1");
    const cookie = redirect?.headers.get("set-cookie");
    expect(cookie).toContain("Path=/api/control/dashboard");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");

    const cookieHeader = cookie?.split(";", 1)[0] ?? "";
    const request = (suffix: string, headers?: Record<string, string>) =>
      Effect.promise(() =>
        fetch(base + "/api/control/dashboard" + suffix, { headers: { ...headers } }),
      );
    const privatePage = yield* request("", { cookie: cookieHeader });
    expect(privatePage.status).toBe(200);
    expect(yield* Effect.promise(() => privatePage.text())).not.toContain("Private chat");
    expect(
      (yield* request("", { cookie: cookieHeader, "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);
    expect((yield* request("")).status).toBe(401);
    const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const authFailure = yield* auth
      .authenticateHttpRequest(
        HttpServerRequest.fromWeb(
          new Request(base + "/api/auth/session", { headers: { cookie: cookieHeader } }),
        ),
      )
      .pipe(Effect.flip);
    expect(EnvironmentAuth.isServerAuthCredentialError(authFailure)).toBe(true);

    const expiring = yield* begin();
    const { ticket: expired } = (yield* Effect.promise(() => expiring.json())) as {
      ticket: string;
    };
    yield* TestClock.adjust("31 seconds");
    expect((yield* redeem(expired)).status).toBe(403);
    yield* TestClock.adjust("5 minutes");
    expect((yield* request("", { cookie: cookieHeader })).status).toBe(401);
  }).pipe(Effect.scoped, Effect.provide([NodeCrypto.layer, NodeServices.layer])),
);
