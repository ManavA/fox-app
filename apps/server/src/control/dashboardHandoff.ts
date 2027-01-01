import { isValidDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as ServerConfig from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";

export const DASHBOARD_PATH = "/api/control/dashboard";
export const DASHBOARD_HANDOFF_PATH = `${DASHBOARD_PATH}/handoff`;
const ticketLifetimeMs = 30_000;
const sessionLifetimeMs = 5 * 60_000;
const maxEntries = 256;
const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
const denied = HttpServerResponse.empty({ status: 403, headers });
const handoffInput = HttpServerRequest.schemaBodyJson(
  Schema.Struct({ environmentId: Schema.String, hidePrivateDetails: Schema.Boolean }),
);

function isLocalRequest(request: HttpServerRequest.HttpServerRequest) {
  const host = request.headers.host ?? "";
  const peer = Option.getOrUndefined(request.peerAddress) ?? "";
  return (
    /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i.test(host) &&
    /^(?:::1|(?:::ffff:)?127\.\d+\.\d+\.\d+)$/i.test(peer) &&
    request.headers.forwarded === undefined &&
    request.headers["x-forwarded-for"] === undefined &&
    request.headers["x-forwarded-host"] === undefined &&
    request.headers["cf-ray"] === undefined
  );
}

type Grant = { readonly hidePrivateDetails: boolean; readonly expiresAt: number };

function saveGrant(grants: Map<string, Grant>, value: Grant, key: string, now: number) {
  for (const [candidate, grant] of grants) {
    if (grant.expiresAt <= now) grants.delete(candidate);
  }
  if (grants.size === maxEntries) return false;
  grants.set(key, value);
  return true;
}

export class DashboardHandoff extends Context.Service<
  DashboardHandoff,
  {
    readonly issue: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      HttpServerRequest.HttpServerRequest
    >;
    readonly redeem: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      HttpServerRequest.HttpServerRequest
    >;
    readonly read: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<Grant | undefined>;
  }
>()("t3/control/dashboardHandoff") {}

export const dashboardHandoffLayer = Layer.effect(
  DashboardHandoff,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const identity = yield* ServerEnvironmentIdentity;
    const tickets = new Map<string, Grant>();
    const sessions = new Map<string, Grant>();
    // Cookies span ports. Give each local Fox backend its own dashboard cookie name.
    const cookieName = `fox_control_dashboard_${config.port}`;
    const random = yield* SecureRandom.SecureRandom;
    const token = random
      .randomBytes(32)
      .pipe(Effect.map((bytes) => Buffer.from(bytes).toString("hex")));
    const secret = config.mode === "desktop" ? config.desktopBootstrapSecret : undefined;
    const mac = yield* Mac.Mac;
    const issue = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (secret === undefined || !isLocalRequest(request)) return denied;
      const proof = request.headers.authorization?.match(/^Bearer ([^\s]+)$/)?.[1];
      const now = yield* Clock.currentTimeMillis;
      if (
        proof === undefined ||
        !(yield* isValidDesktopBootstrapToken(secret, proof, now).pipe(
          Effect.provideService(Mac.Mac, mac),
        ))
      )
        return denied;
      const input = yield* handoffInput.pipe(Effect.option);
      if (Option.isNone(input) || input.value.environmentId !== (yield* identity.getEnvironmentId))
        return denied;

      const ticket = yield* token;
      const grant = {
        hidePrivateDetails: input.value.hidePrivateDetails,
        expiresAt: now + ticketLifetimeMs,
      };
      return saveGrant(tickets, grant, ticket, now)
        ? HttpServerResponse.jsonUnsafe({ ticket }, { headers })
        : HttpServerResponse.empty({ status: 503, headers });
    });
    const redeem = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!isLocalRequest(request)) return denied;
      const ticket = new URL(request.url, "http://localhost").searchParams.get("ticket");
      if (ticket === null) return denied;
      const now = yield* Clock.currentTimeMillis;
      const grant = tickets.get(ticket);
      // Look up and consume in one synchronous step to reject concurrent replays.
      tickets.delete(ticket);
      if (grant === undefined || grant.expiresAt <= now) return denied;

      const cookie = yield* token;
      if (!saveGrant(sessions, { ...grant, expiresAt: now + sessionLifetimeMs }, cookie, now)) {
        return HttpServerResponse.empty({ status: 503, headers });
      }
      return HttpServerResponse.redirect(
        grant.hidePrivateDetails ? `${DASHBOARD_PATH}?private=1` : DASHBOARD_PATH,
        { status: 303, headers },
      ).pipe(
        HttpServerResponse.setCookieUnsafe(cookieName, cookie, {
          httpOnly: true,
          sameSite: "strict",
          secure: request.protocol === "https",
          path: DASHBOARD_PATH,
          maxAge: sessionLifetimeMs,
        }),
      );
    });
    const read = Effect.fn("DashboardHandoff.read")(function* (
      request: HttpServerRequest.HttpServerRequest,
    ) {
      if (!isLocalRequest(request)) return undefined;
      const cookie = request.cookies[cookieName];
      if (cookie === undefined) return undefined;
      const session = sessions.get(cookie);
      return session !== undefined && session.expiresAt > (yield* Clock.currentTimeMillis)
        ? session
        : undefined;
    });
    return DashboardHandoff.of({ issue, redeem, read });
  }),
);

export const dashboardHandoffRoutes = Layer.merge(
  HttpRouter.add(
    "POST",
    DASHBOARD_HANDOFF_PATH,
    Effect.flatMap(DashboardHandoff, ({ issue }) => issue).pipe(HttpMiddleware.withLoggerDisabled),
  ),
  HttpRouter.add(
    "GET",
    DASHBOARD_HANDOFF_PATH,
    Effect.flatMap(DashboardHandoff, ({ redeem }) => redeem).pipe(
      HttpMiddleware.withLoggerDisabled,
    ),
  ),
);
