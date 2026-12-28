import { useAuth } from "@clerk/react";
import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import { Link } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { MOBILE_APP_URL } from "../../../branding";
import { useCloudLinkState } from "../../../cloud/cloudLinkState";
import { hasCloudPublicConfig } from "../../../cloud/publicConfig";
import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { phoneWayKey, StoredPhoneWay } from "../../../onboarding/welcomeState";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { useEnvironmentScope } from "../../../state/session";
import { retryClerkLoad, useClerkLoadFailed } from "../../clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "../../clerk/useT3ConnectAuthPrompt";
import { Button } from "../../ui/button";
import { QRCodeSvg } from "../../ui/qr-code";
import { PhonePairingDialog } from "../PhonePairingDialog";
import { SetupCard } from "./SetupCard";

/** Pairing a phone with a code; the app that needs a T3 Connect account is the other way. */
export function PhoneStep({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [storedWay, storeWay] = useLocalStorage(phoneWayKey(environmentId), null, StoredPhoneWay);
  // Fox restarts to open itself to other devices, then goes on where it was.
  const [resumed] = useState(storedWay);
  const [open, setOpen] = useState(resumed !== null);
  const [usesApp, setUsesApp] = useState(false);
  const canUseApp = useOffersConnectApp(environmentId);
  if (usesApp) {
    return (
      <>
        <ConnectAppCard environmentId={environmentId} />
        <OtherWay onClick={() => setUsesApp(false)}>{gt`Pair with a code instead`}</OtherWay>
      </>
    );
  }
  return (
    <>
      <SetupCard>
        <div className="flex flex-col items-center gap-3 py-3 text-center">
          <p className="text-sm text-pretty text-muted-foreground">
            <T>Scan a code, and Fox opens in the phone's browser. There is nothing to install.</T>
          </p>
          <Button onClick={() => setOpen(true)}>
            <T>Pair a phone or tablet</T>
          </Button>
        </div>
      </SetupCard>
      {canUseApp ? (
        <OtherWay onClick={() => setUsesApp(true)}>{gt`Use the T3 Code app instead`}</OtherWay>
      ) : null}
      {open ? (
        <PhonePairingDialog
          environmentId={environmentId}
          resumed={resumed}
          onRestart={storeWay}
          onClose={() => {
            storeWay(null);
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

function OtherWay({
  onClick,
  children,
}: {
  readonly onClick: () => void;
  readonly children: string;
}) {
  return (
    <div className="mt-2 flex justify-center">
      <Button size="sm" variant="ghost-muted" onClick={onClick}>
        {children}
      </Button>
    </div>
  );
}

/** Whether this computer can be shared with the T3 Code app, which needs T3 Connect. */
function useOffersConnectApp(environmentId: EnvironmentId) {
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const policy = useManagedPolicy(environmentId);
  return (
    hasCloudPublicConfig() &&
    canReadRelay &&
    canWriteRelay &&
    managedCapabilityDenial(policy, "connect") === undefined
  );
}

/** Getting the phone app, then signing in to the same account on both. */
function ConnectAppCard({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  return (
    <SetupCard>
      <div className="flex flex-wrap items-center gap-8 py-4">
        <ol className="min-w-0 flex-1 basis-60 space-y-6">
          <NumberedItem number={1}>
            <p className="text-sm text-foreground">
              <T>Scan with your phone to get the app.</T>
            </p>
          </NumberedItem>
          <NumberedItem number={2}>
            <PhoneConnectLink environmentId={environmentId} />
          </NumberedItem>
        </ol>
        {/* One code for both stores: the link opens the store that matches the phone. */}
        <div className="shrink-0 rounded-xl bg-white p-2">
          <QRCodeSvg
            value={MOBILE_APP_URL}
            size={156}
            level="M"
            marginSize={2}
            title={gt`T3 Code app for iPhone and Android`}
          />
        </div>
      </div>
    </SetupCard>
  );
}

function NumberedItem({
  number,
  children,
}: {
  readonly number: number;
  readonly children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <span className="w-3 shrink-0 text-sm text-muted-foreground tabular-nums">{number}</span>
      <div className="flex min-w-0 flex-col items-start gap-2">{children}</div>
    </li>
  );
}

/** Whether the phone app can reach this computer through T3 Connect. */
function usePhoneLink(environmentId: EnvironmentId) {
  const { isLoaded, isSignedIn, userId } = useAuth({ treatPendingAsSignedOut: false });
  const linkState = useCloudLinkState(environmentId);
  const link = linkState.data;
  // The phone reaches this computer through its tunnel; older servers leave that flag out.
  const shared =
    link !== null &&
    link.linked &&
    link.linkRevoked !== true &&
    link.cloudUserId === userId &&
    link.managedTunnelActive !== false;
  // The server checks the tunnel on its own; until it has, the result is unknown.
  const reachability = shared ? link.reachability?.status : undefined;
  return { isLoaded, isSignedIn, linkState, shared, reachability };
}

function PhoneConnectLink({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { isLoaded, isSignedIn, linkState, shared, reachability } = usePhoneLink(environmentId);
  const gt = useGT();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const refreshLinkState = useEffectEvent(linkState.refresh);
  // The server rechecks the tunnel every 30 s; read its latest result while this panel is open.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 30 s interval that refreshes the cloud link reachability while mounted
  useEffect(() => {
    const interval = window.setInterval(() => refreshLinkState(), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  const link = linkState.data;
  const settingsLink = (label: string) => (
    <Button variant="outline" size="xs" render={<Link to="/settings/access" />}>
      {label}
    </Button>
  );
  if (isSignedIn && link === null && linkState.isPending) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Checking Fox Connect…</T>
      </p>
    );
  }
  if (isSignedIn && linkState.error !== null) {
    return (
      <>
        <p className="text-sm text-foreground">
          <T>Could not check Fox Connect.</T>
        </p>
        {settingsLink(gt`Check Fox Connect`)}
      </>
    );
  }
  if (isSignedIn && reachability === "reachable") {
    return (
      <p className="flex gap-1.5 text-sm text-foreground">
        <CheckIcon className="mt-0.5 size-4 shrink-0 text-success-foreground" />
        <T>Your phone can reach this computer. Sign in to the app with the same account.</T>
      </p>
    );
  }
  if (isSignedIn && shared && reachability === undefined) {
    return (
      <p className="text-sm text-foreground">
        <T>Fox Connect is on for this computer. Sign in to the app with the same account.</T>
      </p>
    );
  }
  if (isSignedIn) {
    // Signing in alone does not share this computer, for example after "Not now".
    return (
      <>
        <p className="text-sm text-foreground">
          {shared
            ? gt`Fox Connect is on, but the app cannot reach this computer.`
            : gt`Signed in. Share this computer so the app can reach it.`}
        </p>
        {settingsLink(shared ? gt`Check Fox Connect` : gt`Set up Fox Connect`)}
      </>
    );
  }
  return (
    <>
      <p className="text-sm text-foreground">
        <T>Sign in to Fox Connect here, then in the app with the same account.</T>
      </p>
      {loadFailed ? (
        <Button variant="outline" size="xs" onClick={retryClerkLoad}>
          <T>Retry sign-in</T>
        </Button>
      ) : (
        <Button variant="outline" size="xs" disabled={!isLoaded} onClick={openAuthPrompt}>
          <T>Sign in to Fox Connect</T>
        </Button>
      )}
    </>
  );
}
