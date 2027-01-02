import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import {
  DESKTOP_HANDOFF_HEADER,
  DESKTOP_SERVICE_ACTIVITY_PATH,
  DesktopServiceActivity,
  type RunningWork,
  SERVICE_RESTART_PATH,
  ServiceRestartInput,
} from "@t3tools/contracts/desktopBootstrap";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { describeRunningWork } from "../background/describeRunningWork.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";

const REQUEST_TIMEOUT = "10 seconds";

export type SwitchReadiness =
  /** Nothing runs in the service, and it takes no new work until `release` or its restart. */
  | { readonly _tag: "Ready"; readonly release: Effect.Effect<void> }
  | { readonly _tag: "Busy"; readonly blockers: ReadonlyArray<RunningWork> }
  /** The service runs and did not say what it does, which older versions cannot. */
  | { readonly _tag: "Unknown" };

export interface ServiceSwitch {
  readonly prepare: Effect.Effect<SwitchReadiness>;
  /** Whether the running service will restart by itself once its work ends. */
  readonly restartWhenIdle: (targetVersion: string) => Effect.Effect<boolean>;
}

export const ServiceSwitchRef = Context.Reference<ServiceSwitch | undefined>(
  "t3/cli/serviceSwitch",
  { defaultValue: () => undefined },
);

const decodeActivity = HttpClientResponse.schemaBodyJson(DesktopServiceActivity);

export const makeServiceSwitch = (config: ServerConfig.ServerConfig["Service"]): ServiceSwitch => {
  const running = readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
    // A server started by hand is not the service, and a service restart leaves it alone.
    Effect.map(Option.filter((state) => state.serviceManaged === true)),
    Effect.provide(NodeServices.layer),
  );
  const withClient = Effect.fn("cli.service_switch.with_client")(
    function* <A, E>(origin: string, use: (client: HttpClient.HttpClient) => Effect.Effect<A, E>) {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const session = yield* Effect.acquireRelease(
        auth.issueSession({
          scopes: [
            AuthOrchestrationReadScope,
            AuthSettingsWriteScope,
            AuthEnvironmentMaintainScope,
          ],
          subject: "cli",
          label: "fox-app cli",
        }),
        ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore),
      );
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest((request) =>
          request.pipe(
            HttpClientRequest.prependUrl(origin),
            HttpClientRequest.bearerToken(session.token),
          ),
        ),
      );
      return yield* use(client);
    },
    Effect.timeout(REQUEST_TIMEOUT),
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        EnvironmentAuth.layerRuntime.pipe(Layer.provide(ServerConfig.layer(config))),
        FetchHttpClient.layer,
      ).pipe(Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
    ),
    Effect.provideService(References.MinimumLogLevel, "Error"),
  );

  const prepare = Effect.gen(function* () {
    const state = yield* running;
    if (Option.isNone(state)) return { _tag: "Ready", release: Effect.void } as SwitchReadiness;
    const { origin } = state.value;
    const id = `cli-${process.pid}`;
    const signal = (method: "POST" | "DELETE") =>
      HttpClientRequest.make(method)(DESKTOP_SERVICE_ACTIVITY_PATH).pipe(
        HttpClientRequest.setHeader(DESKTOP_HANDOFF_HEADER, id),
      );
    return yield* withClient(origin, (client) =>
      Effect.gen(function* () {
        const response = yield* client.execute(signal("POST"));
        if (response.status === 204) {
          const release = withClient(origin, (again) => again.execute(signal("DELETE"))).pipe(
            Effect.ignore,
          );
          return { _tag: "Ready", release } as SwitchReadiness;
        }
        if (response.status !== 409) return { _tag: "Unknown" } as SwitchReadiness;
        // Versions before this one answer without saying what runs.
        const { blockers } = yield* decodeActivity(response).pipe(
          Effect.orElseSucceed((): typeof DesktopServiceActivity.Type => ({ working: true })),
        );
        return { _tag: "Busy", blockers: blockers ?? [] } as SwitchReadiness;
      }),
    );
  }).pipe(Effect.catchCause(() => Effect.succeed<SwitchReadiness>({ _tag: "Unknown" })));

  const restartWhenIdle: ServiceSwitch["restartWhenIdle"] = Effect.fn(
    "cli.service_switch.restart_when_idle",
  )(
    function* (targetVersion) {
      const state = yield* running;
      if (Option.isNone(state)) return false;
      return yield* withClient(state.value.origin, (client) =>
        HttpClientRequest.post(SERVICE_RESTART_PATH).pipe(
          HttpClientRequest.schemaBodyJson(ServiceRestartInput)({ targetVersion }),
          Effect.flatMap(client.execute),
          Effect.map((response) => response.status === 200),
        ),
      );
    },
    Effect.catchCause(() => Effect.succeed(false)),
  );

  return { prepare, restartWhenIdle };
};

/** What the person reads when a new version is ready and the service still works. */
export const describeWaitingSwitch = (input: {
  readonly readiness: Exclude<SwitchReadiness, { readonly _tag: "Ready" }>;
  readonly scheduled: boolean;
  readonly targetVersion: string | undefined;
  readonly nowCommand: string;
}) => {
  const ready =
    input.targetVersion === undefined
      ? "The restart is ready."
      : `Fox ${input.targetVersion} is ready.`;
  return [
    ready,
    input.readiness._tag === "Unknown"
      ? "  The background service is running and cannot say what runs in it."
      : `  Still running: ${describeRunningWork(input.readiness.blockers)}.`,
    input.scheduled
      ? "  The background service switches by itself when that ends."
      : "  The background service switches the next time it starts.",
    `  To switch now and stop running work, run \`${input.nowCommand}\`.`,
  ].join("\n");
};
