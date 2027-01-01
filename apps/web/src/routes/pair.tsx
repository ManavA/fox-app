import { EnvironmentId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { hostedThreadLink } from "@t3tools/shared/threadLinks";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import {
  HostedPairingRouteSurface,
  PairingPendingSurface,
  PairingRouteSurface,
} from "../components/auth/PairingRouteSurface";
import {
  heldPairingToken,
  takeHostedPairingRequest,
  watchHostedPairingRequest,
} from "../hostedPairing";
import { useState, useSyncExternalStore } from "react";
import { skipPermissionNotice } from "../components/PermissionUpdateNotice";

const SessionHandoff = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  terminalId: Schema.optionalKey(TrimmedNonEmptyString),
});
type SessionHandoff = typeof SessionHandoff.Type;
const isSessionHandoff = Schema.is(SessionHandoff);

export const Route = createFileRoute("/pair")({
  validateSearch: (search): { session?: SessionHandoff } =>
    isSessionHandoff(search.session) ? { session: search.session } : {},

  beforeLoad: async ({ context, search: { session } }) => {
    const { authGateState } = context;
    if (authGateState.status === "hosted-pairing") {
      return {
        authGateState,
      };
    }

    if (authGateState.status === "authenticated" && session !== undefined) {
      throw redirect({
        to: "/threads/$environmentId/$threadId",
        params: { environmentId: session.environmentId, threadId: session.threadId },
        search: { terminal: session.terminalId },
        replace: true,
      });
    }

    if (
      authGateState.status === "authenticated" ||
      authGateState.status === "hosted-static" ||
      authGateState.status === "guest"
    ) {
      throw redirect({ to: "/", replace: true });
    }
    return {
      authGateState,
    };
  },
  component: PairRouteView,
  pendingComponent: PairRoutePendingView,
});

function chatPath(session: SessionHandoff): string {
  const next = new URL(hostedThreadLink(session, window.location.origin));
  if (session.terminalId !== undefined) {
    next.searchParams.set("terminal", JSON.stringify(session.terminalId));
  }
  return next.pathname + next.search;
}

const decodeSessionHandoff = Schema.decodeUnknownOption(Schema.fromJsonString(SessionHandoff));

function PairRouteView() {
  const search = Route.useSearch();
  // A new link in this tab starts the page over.
  const token = useSyncExternalStore(watchHostedPairingRequest, heldPairingToken);
  return <PairView key={token} linked={search.session} />;
}

function PairView({ linked }: { readonly linked: SessionHandoff | undefined }) {
  const router = useRouter();
  // The relay's link has it behind `#`, so that the page's server does not learn which chat it is.
  const [session] = useState(
    () =>
      linked ??
      Option.getOrUndefined(
        decodeSessionHandoff(takeHostedPairingRequest()?.invitation?.session ?? ""),
      ),
  );
  const { authGateState } = Route.useRouteContext();

  if (!authGateState) {
    return null;
  }

  if (authGateState.status === "hosted-pairing") {
    return session === undefined ? (
      <HostedPairingRouteSurface />
    ) : (
      <HostedPairingRouteSurface
        nextPath={chatPath(session)}
        onPaired={() => skipPermissionNotice(session.environmentId)}
      />
    );
  }

  return (
    <PairingRouteSurface
      auth={authGateState.auth}
      onAuthenticated={() => {
        // Recreate the connection so WebSocket and cached scopes use the new pairing cookie.
        if (session !== undefined) {
          skipPermissionNotice(session.environmentId);
          window.location.replace(chatPath(session));
          return;
        }
        router.history.replace("/");
        router.history.flush();
        window.location.reload();
      }}
      {...(authGateState.errorMessage ? { initialErrorMessage: authGateState.errorMessage } : {})}
    />
  );
}

function PairRoutePendingView() {
  return <PairingPendingSurface />;
}
