import { mcpClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2LinkOrigin } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as AuthSessions from "../persistence/AuthSessions.ts";

/** What a link's session is called in the peer's Connections, before this environment's label. */
export const LINK_CLIENT_NAME_PREFIX = "T3 Code · ";

/**
 * The linked computer a call works for. New threads and schedules carry it, so they end with that
 * computer's access. Unset for the person here.
 */
export const WorkOrigin = Context.Reference<OrchestrationV2LinkOrigin | undefined>(
  "t3/auth/WorkOrigin",
  { defaultValue: () => undefined },
);

/** A moved chat that the person here took over and has written in since is theirs. */
export const isOwnWork = (origin: OrchestrationV2LinkOrigin) =>
  origin.adopted === true && origin.writtenHere === true;

export class LinkedWork extends Context.Service<
  LinkedWork,
  {
    /** Whether that computer still has the access it had when it started this. */
    readonly mayRun: (origin: OrchestrationV2LinkOrigin) => Effect.Effect<boolean>;
  }
>()("t3/auth/WorkOrigin/LinkedWork") {}

const make = Effect.gen(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  return LinkedWork.of({
    mayRun: Effect.fn("LinkedWork.mayRun")(
      function* ({ sessionId, access = "approval-required" }) {
        const found = yield* sessions.getById({ sessionId: AuthSessionId.make(sessionId) });
        if (Option.isNone(found) || found.value.revokedAt !== null) return false;
        return (
          DateTime.isGreaterThan(found.value.expiresAt, yield* DateTime.now) &&
          mcpClientScopes(access).every((scope) => found.value.scopes.includes(scope))
        );
      },
      Effect.catch((cause) =>
        Effect.logWarning("The access of a linked computer could not be read", { cause }).pipe(
          Effect.as(false),
        ),
      ),
    ),
  });
});

export const layer = Layer.effect(LinkedWork, make).pipe(Layer.provide(AuthSessions.layer));
