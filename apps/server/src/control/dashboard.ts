import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ControlOverviewResult } from "@t3tools/contracts/controlOverview";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { readControlOverview } from "../orchestration-v2/ControlOverview.ts";
import { dashboardPage } from "./presentation.ts";

export const DASHBOARD_PATH = "/api/control/dashboard";

const headers = {
  "cache-control": "private, no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  vary: "Accept-Language",
};

export function dashboardRoute<E, R>(read: Effect.Effect<ControlOverviewResult, E, R>) {
  return HttpRouter.add(
    "GET",
    DASHBOARD_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const language = request.headers["accept-language"] ?? "";
      const page = (content: Parameters<typeof dashboardPage>[0], status: number) =>
        HttpServerResponse.text(dashboardPage(content, language), {
          status,
          headers,
          contentType: "text/html; charset=utf-8",
        });
      return yield* auth.authenticateHttpRequest(request).pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            Effect.succeed(
              EnvironmentAuth.isServerAuthCredentialError(error)
                ? page("signIn", 401)
                : page("unavailable", 503),
            ),
          onSuccess: (session) =>
            session.scopes.includes(AuthOrchestrationReadScope)
              ? read.pipe(
                  Effect.match({
                    onFailure: () => page("unavailable", 503),
                    onSuccess: (overview) => page(overview, 200),
                  }),
                )
              : Effect.succeed(page("denied", 403)),
        }),
      );
    }),
  );
}

export const layer = dashboardRoute(readControlOverview({}));
