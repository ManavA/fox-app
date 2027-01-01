import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ControlOverviewResult } from "@t3tools/contracts/controlOverview";
import { redactSecrets } from "@t3tools/shared/redactSecrets";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { overviewLinkScope, readControlOverview } from "../orchestration-v2/ControlOverview.ts";
import { ProjectService } from "../project/ProjectService.ts";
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

type DashboardView = NonNullable<Parameters<typeof dashboardPage>[2]>;

export function dashboardRoute<E, R>(
  read: (
    session: EnvironmentAuth.AuthenticatedSession,
  ) => Effect.Effect<
    { readonly overview: ControlOverviewResult; readonly view?: DashboardView },
    E,
    R
  >,
) {
  return HttpRouter.add(
    "GET",
    DASHBOARD_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const language = request.headers["accept-language"] ?? "";
      const hidePrivateDetails = new URL(request.url, "http://localhost").searchParams.has(
        "private",
      );
      const page = (
        content: Parameters<typeof dashboardPage>[0],
        status: number,
        view?: DashboardView,
      ) =>
        HttpServerResponse.text(dashboardPage(content, language, { ...view, hidePrivateDetails }), {
          status,
          headers,
          contentType: "text/html; charset=utf-8",
        });
      const site = request.headers["sec-fetch-site"];
      const openedByPerson =
        request.headers["sec-fetch-mode"] === "navigate" &&
        request.headers["sec-fetch-dest"] === "document" &&
        request.headers["sec-fetch-user"] === "?1";
      if ((site === "cross-site" || site === "same-site") && !openedByPerson) {
        return page("denied", 403);
      }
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
              ? read(session).pipe(
                  Effect.match({
                    onFailure: () => page("unavailable", 503),
                    onSuccess: ({ overview, view }) => page(overview, 200, view),
                  }),
                )
              : Effect.succeed(page("denied", 403)),
        }),
      );
    }),
  );
}

export const layer = dashboardRoute(
  Effect.fn("control.dashboard")(function* (session) {
    const identity = yield* ServerEnvironmentIdentity;
    const projects = yield* ProjectService;
    const environmentId = yield* identity.getEnvironmentId;
    const overview = yield* readControlOverview({}, overviewLinkScope(session.origin));
    const projectIds = [
      ...new Set(
        Object.values(overview.sections)
          .flatMap(({ items }) => items)
          .flatMap((item) =>
            item.kind === "workflow" && item.projectId !== undefined ? [item.projectId] : [],
          ),
      ),
    ];
    const projectLabels = new Map(
      projectIds.length === 0
        ? []
        : (yield* projects.listShells({ projectIds }).pipe(Effect.orElseSucceed(() => []))).map(
            (project) => [project.id, redactSecrets(project.title)] as const,
          ),
    );
    return { overview, view: { environmentId, projectLabels } };
  }),
);
