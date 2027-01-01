import {
  resolveDirectPairingUrl,
  resolveRelayPairingUrl,
  sessionHandoffScopes,
  type SessionHandoffTarget,
} from "@t3tools/client-runtime/environment-access";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  type AuthAccessSnapshot,
  type AuthGrantScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BrowserLinkOffer } from "@t3tools/contracts/pairing";
import { Link as RouteLink } from "@tanstack/react-router";
import { T, msg, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  MonitorIcon,
  NetworkIcon,
  SmartphoneIcon,
  WifiIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { isElectron } from "../../env";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import {
  bestPhoneWay,
  phoneWays,
  type PhoneWayKind,
  type PhoneWays,
} from "../../onboarding/phonePairing.logic";
import { desktopNetworkAccessStateAtom } from "../../state/desktopNetworkAccess";
import { pairingEnvironment, usePairingHosts } from "../../state/pairing";
import { phoneAlertsEnvironment } from "../../state/phoneAlerts";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { RelayOptIn } from "../RelayOptIn";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { QRCodeSvg } from "../ui/qr-code";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { ChoiceTiles } from "./steps/ChoiceTiles";
import { useAccess, usePairingCode } from "./usePairingCode";

const TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";
const TAILSCALE_DNS_URL = "https://login.tailscale.com/admin/dns";

/** Lets a phone or tablet in: first a way to reach this computer, then a code to scan. */
export function PhonePairingDialog({
  environmentId,
  chat,
  resumed,
  onRestart,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly chat?: SessionHandoffTarget | undefined;
  /** The way Fox has just restarted for. */
  readonly resumed: PhoneWayKind | null;
  /** Keeps the way over the restart that opens it, or forgets it when that failed. */
  readonly onRestart: (way: PhoneWayKind | null) => void;
  readonly onClose: () => void;
}) {
  const desktop = useEnvironmentQuery(isElectron ? desktopNetworkAccessStateAtom : null);
  const address = useEnvironmentQuery(phoneAlertsEnvironment.address({ environmentId, input: {} }));
  const offersRelay = usePairingHosts().some((host) => host.environmentId === environmentId);
  const pairing = useEnvironmentQuery(
    offersRelay ? pairingEnvironment.state({ environmentId, input: {} }) : null,
  );
  const relay = pairing.data?.relay;
  const [overRelay, setOverRelay] = useState(false);
  const exposure = desktop.data?.serverExposureState ?? null;
  const ways = phoneWays({
    exposure,
    address: address.data,
    pageUrl: isElectron ? null : location.href,
  });
  const [chosen, setChosen] = useState(resumed);
  // Back shows the ways again, also when one of them already works.
  const [picking, setPicking] = useState(false);
  const isLoading = chosen === null && (address.data === null || (isElectron && exposure === null));
  const kind = chosen ?? bestPhoneWay(ways);
  const way = ways[kind];
  const url = way.state === "ready" && !picking ? way.url : null;
  const relayFallback =
    (relay?.browserPage === true || relay?.browsers === true) && !overRelay ? (
      <RelayOptIn
        environmentId={environmentId}
        enabled={relay.on}
        onReady={() => {
          setPicking(false);
          setOverRelay(true);
        }}
      />
    ) : null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-md">
        {isLoading ? (
          <Loading />
        ) : chat !== undefined && url === null && !overRelay ? (
          <>
            <DialogHeader>
              <DialogTitle>
                <T>Open on another device</T>
              </DialogTitle>
              <DialogDescription>
                {ways.network.state === "closed" ? (
                  <T>
                    Only this computer can open Fox now. Allow network access in Sharing & access
                    first.
                  </T>
                ) : ways.network.state === "no-network" ? (
                  <T>
                    This computer is on no network. Connect it to the network of the other device,
                    then try again.
                  </T>
                ) : (
                  <T>
                    Other devices cannot reach this Fox. Start its server so that your network can
                    reach it, or share it through Tailscale.
                  </T>
                )}
              </DialogDescription>
            </DialogHeader>
            {relayFallback === null ? null : <DialogPanel>{relayFallback}</DialogPanel>}
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                <T>Done</T>
              </Button>
              <ConnectionSettingsButton environmentId={environmentId} onClose={onClose} />
            </DialogFooter>
          </>
        ) : url === null && !overRelay ? (
          <WayStep
            environmentId={environmentId}
            ways={ways}
            kind={kind}
            onKind={setChosen}
            relayFallback={relayFallback}
            isResumed={resumed === kind}
            onRestart={onRestart}
            onSignedIn={address.refresh}
            onContinue={() => {
              setChosen(kind);
              setPicking(false);
            }}
          />
        ) : (
          <ScanStep
            key={url}
            overRelay={overRelay}
            environmentId={environmentId}
            chat={chat}
            url={url}
            needsTailscale={kind === "tailscale"}
            relayFallback={relayFallback}
            onBack={
              chat === undefined
                ? () => {
                    setOverRelay(false);
                    setPicking(true);
                  }
                : undefined
            }
            onClose={onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

/** This computer and the phone, with a line that closes once they can talk. */
function Link({ progress }: { readonly progress: "none" | "reachable" | "joined" }) {
  const done = progress === "joined";
  const device = (Icon: LucideIcon, isOn: boolean) => (
    <span
      className={cn(
        "flex size-14 items-center justify-center rounded-2xl border transition-colors",
        isOn ? "border-primary/40 bg-primary/12 text-primary" : "text-muted-foreground",
        done && "border-success/40 bg-success/12 text-success",
      )}
    >
      <Icon className="size-7" />
    </span>
  );
  return (
    <div aria-hidden className="flex items-center justify-center gap-3 py-1">
      {device(MonitorIcon, true)}
      <span className="relative flex w-20 items-center">
        <span
          className={cn(
            "w-full border-t-2 transition-colors",
            progress === "none" ? "border-dashed" : "border-primary/50",
            done && "border-success",
          )}
        />
        {done ? (
          <span className="absolute left-1/2 flex size-6 -translate-x-1/2 items-center justify-center rounded-full bg-success text-white">
            <CheckIcon className="size-4" />
          </span>
        ) : null}
      </span>
      {device(SmartphoneIcon, done)}
    </div>
  );
}

function WayStep({
  environmentId,
  ways,
  kind,
  onKind,
  relayFallback,
  isResumed,
  onRestart,
  onSignedIn,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly ways: PhoneWays;
  readonly kind: PhoneWayKind;
  readonly onKind: (kind: PhoneWayKind) => void;
  readonly relayFallback: ReactNode;
  readonly isResumed: boolean;
  readonly onRestart: (way: PhoneWayKind | null) => void;
  readonly onSignedIn: () => void;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const way = ways[kind];
  const icon = (Icon: LucideIcon) => (
    <span aria-hidden className="flex h-16 items-center justify-center rounded-lg bg-muted/40">
      <Icon className="size-6 text-muted-foreground" />
    </span>
  );
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Pair a phone or tablet</T>
        </DialogTitle>
        <DialogDescription>
          <T>Choose how it reaches this computer. You need no account with Fox.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <Link progress={way.state === "ready" ? "reachable" : "none"} />
          <ChoiceTiles
            legend={gt`Connection`}
            className="grid-cols-2"
            value={kind}
            onChange={onKind}
            options={[
              { value: "network", label: gt`Same network`, preview: icon(WifiIcon) },
              {
                value: "tailscale",
                label: gt`Tailscale, from anywhere`,
                preview: icon(NetworkIcon),
              },
            ]}
          />
          <div className="flex min-h-28 flex-col items-start gap-3 text-sm">
            {kind === "network" ? (
              <NetworkWay way={ways.network} onRestart={onRestart} />
            ) : (
              <TailscaleWay
                environmentId={environmentId}
                way={ways.tailscale}
                isResumed={isResumed}
                onRestart={onRestart}
                onSignedIn={onSignedIn}
                onNetwork={
                  ways.network.state === "unavailable" ? undefined : () => onKind("network")
                }
              />
            )}
          </div>
          {relayFallback}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button disabled={way.state !== "ready"} onClick={onContinue}>
          <T>Continue</T>
        </Button>
      </DialogFooter>
    </>
  );
}

/** Changes how the desktop app opens Fox, which restarts it. */
function RestartButton({
  way,
  change,
  onRestart,
  children,
}: {
  readonly way: PhoneWayKind;
  readonly change: () => Promise<unknown> | undefined;
  readonly onRestart: (way: PhoneWayKind | null) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const run = async () => {
    setState("busy");
    onRestart(way);
    try {
      await change();
    } catch {
      onRestart(null);
      setState("failed");
    }
  };
  return (
    <>
      <Button size="sm" disabled={state === "busy"} onClick={() => void run()}>
        {state === "busy" ? gt`Restarting Fox…` : children}
      </Button>
      {state === "failed" ? (
        <p role="alert" className="text-destructive-foreground">
          <T>Fox could not change this. Check your network, then try again.</T>
        </p>
      ) : null}
    </>
  );
}

function NetworkWay({
  way,
  onRestart,
}: {
  readonly way: PhoneWays["network"];
  readonly onRestart: (way: PhoneWayKind | null) => void;
}) {
  switch (way.state) {
    case "ready":
      return (
        <p>
          <T>Ready. The phone has to be on the same Wi-Fi or network as this computer.</T>
        </p>
      );
    case "closed":
      return (
        <>
          <p>
            <T>
              Only this computer can open Fox now. If you allow it, devices on your network can
              reach Fox too, and only those you pair get in. Fox restarts, which stops running
              agents, then comes back here.
            </T>
          </p>
          <RestartButton
            way="network"
            change={() => window.desktopBridge?.setServerExposureMode("network-accessible")}
            onRestart={onRestart}
          >
            <T>Allow and restart Fox</T>
          </RestartButton>
        </>
      );
    case "no-network":
      return (
        <p>
          <T>This computer is on no network. Connect it, then open this page again.</T>
        </p>
      );
    case "unavailable":
      return (
        <p>
          <T>
            Fox runs only for this computer. Start it with --host 0.0.0.0 to reach it from your
            network, or use Tailscale.
          </T>
        </p>
      );
  }
}

function PageButton({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  return (
    <Button
      size="sm"
      variant="outline"
      render={<a href={url} target="_blank" rel="noreferrer noopener" />}
    >
      {children}
    </Button>
  );
}

function TailscaleWay({
  environmentId,
  way,
  isResumed,
  onRestart,
  onSignedIn,
  onNetwork,
}: {
  readonly environmentId: EnvironmentId;
  readonly way: PhoneWays["tailscale"];
  readonly isResumed: boolean;
  readonly onRestart: (way: PhoneWayKind | null) => void;
  readonly onSignedIn: () => void;
  readonly onNetwork: (() => void) | undefined;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const instead =
    onNetwork === undefined ? null : (
      <Button size="sm" variant="ghost-muted" onClick={onNetwork}>
        <T>Use the same network instead</T>
      </Button>
    );
  switch (way.state) {
    case "checking":
      return <Spinner />;
    case "ready":
      return (
        <p>
          <T>
            Ready. The phone needs the Tailscale app too, signed in to the same account as this
            computer.
          </T>
        </p>
      );
    case "not-installed":
      return (
        <>
          <p>
            <T>
              Tailscale is a free app that connects your own devices, wherever they are. Install it
              on this computer and on the phone. This page notices by itself.
            </T>
          </p>
          <div className="flex flex-wrap gap-2">
            <PageButton url={TAILSCALE_DOWNLOAD_URL}>
              <T>Get Tailscale</T>
            </PageButton>
            {instead}
          </div>
        </>
      );
    case "signed-out":
    case "needs-approval":
      return (
        <TailscaleSignIn
          environmentId={environmentId}
          needsApproval={way.state === "needs-approval"}
          onSignedIn={onSignedIn}
        />
      );
    case "off":
      return (
        <p>
          <T>
            Tailscale is on this computer but not connected. Open it and turn it on. This page
            notices by itself.
          </T>
        </p>
      );
    case "no-certificates":
      return (
        <>
          <p>
            <T>
              Tailscale is connected, but HTTPS is off for your network. On its DNS page, turn on
              MagicDNS and HTTPS Certificates.
            </T>
          </p>
          <PageButton url={TAILSCALE_DNS_URL}>
            <T>Open Tailscale's DNS page</T>
          </PageButton>
        </>
      );
    case "not-shared":
      return isElectron ? (
        <>
          <p>
            {isResumed
              ? gt`Tailscale is getting the address ready, which can take a minute. If nothing changes, try again.`
              : gt`Tailscale is ready. If you allow it, your own devices can reach Fox through it, and only those you pair get in. Fox restarts, which stops running agents, then comes back here.`}
          </p>
          <RestartButton
            way="tailscale"
            change={() =>
              window.desktopBridge?.setTailscaleServeEnabled({
                enabled: true,
                ...(way.servePort === undefined ? {} : { port: way.servePort }),
              })
            }
            onRestart={onRestart}
          >
            {isResumed ? gt`Try again` : gt`Allow and restart Fox`}
          </RestartButton>
        </>
      ) : (
        <>
          <p>
            <T>
              Tailscale is ready. Now let it share Fox with your own devices: run this command on
              the computer that runs Fox. If Linux refuses it, put sudo in front.
            </T>
          </p>
          <div className="flex w-full items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">
            <code className="min-w-0 flex-1 text-xs break-all">{way.command}</code>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => copyToClipboard(way.command, undefined)}
            >
              {isCopied ? gt`Copied` : gt`Copy`}
            </Button>
          </div>
        </>
      );
  }
}

function TailscaleSignIn({
  environmentId,
  needsApproval,
  onSignedIn,
}: {
  readonly environmentId: EnvironmentId;
  readonly needsApproval: boolean;
  readonly onSignedIn: () => void;
}) {
  const [phase, setPhase] = useState<"idle" | "running" | "cancelled">("idle");
  if (phase === "running") {
    return (
      <RunningSignIn
        environmentId={environmentId}
        onSignedIn={onSignedIn}
        onCancel={() => setPhase("cancelled")}
      />
    );
  }
  return (
    <>
      <p role="status">
        {needsApproval ? (
          <T>
            You are signed in, but an administrator of your Tailscale network has to approve this
            computer. This page notices by itself.
          </T>
        ) : phase === "cancelled" ? (
          <T>Sign-in cancelled. You can start again.</T>
        ) : (
          <T>Tailscale is on this computer but signed out.</T>
        )}
      </p>
      {needsApproval ? null : (
        <Button size="sm" onClick={() => setPhase("running")}>
          <T>Sign in to Tailscale</T>
        </Button>
      )}
    </>
  );
}

/** Mounted while signing in: unmounting ends it on the server too. */
function RunningSignIn({
  environmentId,
  onSignedIn,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly onSignedIn: () => void;
  readonly onCancel: () => void;
}) {
  const signIn = useEnvironmentQuery(
    phoneAlertsEnvironment.tailscaleSignIn({ environmentId, input: {} }),
  );
  const state = signIn.error !== null ? "failed" : (signIn.data?.state ?? "opening");
  const url = signIn.data !== null && "url" in signIn.data ? signIn.data.url : null;
  const reportSignedIn = useEffectEvent(onSignedIn);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the sign-in page once for each link the server sends
  useEffect(() => {
    if (state !== "waiting" || url === null) return;
    // A blocked pop-up leaves the button below.
    void readLocalApi()
      ?.shell.openExternal(url)
      .catch(() => undefined);
  }, [state, url]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the address is a different query on the server, read again once Tailscale is in
  useEffect(() => {
    if (state === "signed-in") reportSignedIn();
  }, [state]);

  if (state === "failed" || state === "timed-out") {
    return (
      <>
        <p role="alert">
          {state === "timed-out" ? (
            <T>Nobody finished the sign-in within ten minutes.</T>
          ) : (
            <T>
              Fox could not start the sign-in. Try again, or sign in with Tailscale itself. This
              page notices by itself.
            </T>
          )}
        </p>
        <Button size="sm" onClick={signIn.refresh}>
          <T>Try again</T>
        </Button>
      </>
    );
  }
  return (
    <>
      <p role="status" className="flex items-start gap-2">
        {state === "signed-in" ? (
          <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        ) : (
          <Spinner className="mt-0.5 size-4 shrink-0" />
        )}
        <span>
          {state === "opening" ? (
            <T>Opening Tailscale's sign-in page…</T>
          ) : state === "waiting" ? (
            <T>Waiting for you to sign in on Tailscale's page in your browser.</T>
          ) : state === "needs-approval" ? (
            <T>
              You are signed in, but an administrator of your Tailscale network has to approve this
              computer.
            </T>
          ) : (
            <T>Signed in.</T>
          )}
        </span>
      </p>
      {state === "signed-in" ? null : (
        <div className="flex flex-wrap gap-2">
          {url === null ? null : (
            <PageButton url={url}>
              {state === "waiting" ? <T>Open the page again</T> : <T>Open the approval page</T>}
            </PageButton>
          )}
          <Button size="sm" variant="ghost-muted" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        </div>
      )}
    </>
  );
}

function Loading() {
  return (
    <DialogPanel>
      <DialogTitle className="sr-only">
        <T>Pair a phone or tablet</T>
      </DialogTitle>
      <div className="flex h-72 items-center justify-center">
        <Spinner />
      </div>
    </DialogPanel>
  );
}

interface ScanStepProps {
  readonly chat?: SessionHandoffTarget | undefined;
  readonly environmentId: EnvironmentId;
  /** Null when only the relay reaches this computer. */
  readonly url: string | null;
  readonly overRelay: boolean;
  readonly relayFallback: ReactNode;
  readonly needsTailscale: boolean;
  readonly onBack?: (() => void) | undefined;
  readonly onClose: () => void;
}

function ConnectionSettingsButton({
  environmentId,
  onClose,
  computers = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly computers?: boolean;
}) {
  const view = useOwnerWindow();
  return (
    <Button
      render={
        <RouteLink
          to={computers ? "/settings/connections" : "/settings/access"}
          {...(computers ? { hash: "paired-computers" } : {})}
          search={{ machine: environmentId }}
          onClick={() => {
            if (view !== window) void window.desktopBridge?.revealWindow();
            onClose();
          }}
        />
      }
    >
      {computers ? <T>Open Computers</T> : <T>Open Sharing & access</T>}
    </Button>
  );
}

const NO_RELAY = {
  off: msg("The relay is switched off."),
  word: msg("The relay wants an invite word. Enter it in Advanced under Paired computers."),
  full: msg("20 phones and browsers use the relay already. Remove one in Sharing & access."),
  limit: msg("The relay takes no more for now. Try again later."),
  unreachable: msg("The relay did not answer. Check the connection, then make a new code."),
} satisfies Record<NonNullable<BrowserLinkOffer["why"]>, string>;

function ScanStep(props: ScanStepProps) {
  const access = useAccess(props.environmentId);
  const terminal = props.chat?.terminalId !== undefined;
  const canControl = useEnvironmentScope(
    props.environmentId,
    terminal ? AuthTerminalOperateScope : AuthOrchestrationOperateScope,
  );
  const [attempt, setAttempt] = useState(0);
  const gt = useGT();
  const [picked, setPicked] = useState<"watch" | "control">("watch");
  const [mode, setMode] = useState<"watch" | "control" | null>(null);
  const options = [
    {
      value: "watch",
      label: gt`Watch only`,
      detail: terminal
        ? gt`Read all chats and watch terminals on this computer. It also sees settings, agent sessions, and the pull requests and issues of your accounts.`
        : gt`Read all chats on this computer. It also sees settings, agent sessions, and the pull requests and issues of your accounts.`,
    },
    ...(canControl
      ? [
          {
            value: "control",
            label: terminal ? gt`Allow terminal control` : gt`Allow replies`,
            detail: terminal
              ? gt`Read chats and run commands in terminals on this computer.`
              : gt`Manage chats and projects, send messages, and approve requests on this computer.`,
          },
        ]
      : []),
  ];
  if (props.chat !== undefined && mode === null) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            <T>Open on another device</T>
          </DialogTitle>
          <DialogDescription>
            <T>What can this device do on this computer?</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <RadioGroup
            aria-label={gt`Access`}
            value={picked}
            onValueChange={(next) => setPicked(next as "watch" | "control")}
          >
            {options.map((option) => (
              <label key={option.value} className="flex items-start gap-2 text-sm">
                <Radio value={option.value} className="mt-0.5" />
                <span>
                  {option.label}
                  <span className="block text-xs text-muted-foreground">{option.detail}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
          <p className="mt-3 text-xs text-muted-foreground">
            <T>
              If this device is already paired, this choice replaces its access to this computer.
            </T>
          </p>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button onClick={() => setMode(picked)}>
            <T>Continue</T>
          </Button>
        </DialogFooter>
      </>
    );
  }
  if (access === null) return <Loading />;
  const scopes = mode === null ? null : sessionHandoffScopes(terminal ? "terminal" : "chat", mode);
  return (
    <LiveCode
      key={`${attempt}:${props.overRelay}`}
      {...props}
      onBack={props.chat === undefined ? props.onBack : () => setMode(null)}
      access={access}
      scopes={scopes}
      onRenew={() => setAttempt((current) => current + 1)}
    />
  );
}

function LiveCode({
  chat,
  environmentId,
  url,
  overRelay,
  needsTailscale,
  relayFallback,
  onBack,
  onClose,
  access,
  scopes,
  onRenew,
}: ScanStepProps & {
  readonly access: AuthAccessSnapshot;
  readonly scopes: ReadonlyArray<AuthGrantScope> | null;
  readonly onRenew: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const { credential, way, why, pairing, secondsLeft } = usePairingCode(
    environmentId,
    access,
    scopes,
    chat !== undefined,
    overRelay,
  );
  const link =
    credential === null
      ? null
      : way !== null
        ? resolveRelayPairingUrl(way, credential, chat)
        : url === null
          ? null
          : resolveDirectPairingUrl(url, credential, chat);
  const joined = pairing.state === "joined";
  const waiting = pairing.state === "waiting";
  const noWay = waiting && link === null;
  const settingsHelp = noWay && (why === "off" || why === "word" || why === "full");
  const countdown =
    secondsLeft === null
      ? null
      : `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {joined ? gt`Paired` : chat ? gt`Open on another device` : gt`Open Fox on the phone`}
        </DialogTitle>
        <DialogDescription>
          {joined
            ? pairing.connected
              ? gt`${{ device: pairing.name }} can now use Fox on this computer.`
              : gt`Waiting for ${{ device: pairing.name }} to connect. Keep Fox open there.`
            : !waiting || noWay
              ? null
              : chat
                ? needsTailscale && way === null
                  ? gt`Connect the other device to your private network, then scan this code.`
                  : gt`Scan this code on the other device.`
                : needsTailscale && way === null
                  ? gt`With Tailscale on, scan this with the camera. Fox opens in the browser.`
                  : gt`Scan this with the camera. Fox opens in the browser.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col items-center gap-5">
          {chat === undefined || joined ? (
            <Link progress={joined ? "joined" : "reachable"} />
          ) : null}
          {joined ? (
            <p role="status" className="text-center text-sm text-muted-foreground">
              <T>You can remove it at any time in Settings, under Sharing & access.</T>
            </p>
          ) : waiting && link !== null ? (
            <>
              <div data-broadcast-private className="rounded-2xl bg-white p-3">
                <QRCodeSvg
                  value={link}
                  size={196}
                  // The relay's link is longer; fewer spare dots keep it easy to scan.
                  level={way === null ? "M" : "L"}
                  marginSize={1}
                  title={chat ? gt`Link for the other device` : gt`Pairing link for the phone`}
                />
              </div>
              {why === null ? null : (
                <p role="alert" className="text-center text-sm">
                  {m(NO_RELAY[why])}{" "}
                  {needsTailscale
                    ? gt`This code works only through Tailscale.`
                    : gt`This code works only on the same network.`}
                </p>
              )}
              {chat === undefined ? (
                <p role="status" className="text-center text-xs text-muted-foreground">
                  <T>Waiting for the phone. The code works once, for five minutes.</T>
                </p>
              ) : (
                <div className="min-w-0 text-center text-sm">
                  <p>
                    {way !== null
                      ? gt`Works from anywhere through the relay`
                      : needsTailscale
                        ? gt`Works through Tailscale`
                        : gt`Works on the same network`}
                  </p>
                  <p dir="ltr" className="break-all text-xs text-muted-foreground">
                    {new URL(link).host}
                  </p>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {gt`Works once. Expires in ${{ countdown }}`}
                  </p>
                </div>
              )}
              {way === null && relayFallback !== null ? (
                <div className="w-full border-t pt-3">
                  <p className="mb-2 text-sm">
                    <T>Can’t reach this computer?</T>
                  </p>
                  {relayFallback}
                </div>
              ) : null}
            </>
          ) : (
            <div className="flex h-52 flex-col items-center justify-center gap-3 text-sm">
              {pairing.state === "opening" ? (
                <Spinner />
              ) : pairing.state === "connecting" ? (
                <>
                  <Spinner />
                  <p role="status">
                    <T>A device is connecting. Continue there.</T>
                  </p>
                </>
              ) : (
                <>
                  <p role="alert" className="text-center">
                    {pairing.state === "expired" ? (
                      <T>This code has expired.</T>
                    ) : pairing.state === "used" ? (
                      <T>This code was used, but the device did not finish. Make a new one.</T>
                    ) : noWay && why !== null ? (
                      m(NO_RELAY[why])
                    ) : (
                      <T>Fox could not make a code.</T>
                    )}
                  </p>
                  <Button
                    size="sm"
                    variant={settingsHelp ? "outline" : "default"}
                    onClick={onRenew}
                  >
                    <T>New code</T>
                  </Button>
                  {settingsHelp ? (
                    <ConnectionSettingsButton
                      environmentId={environmentId}
                      onClose={onClose}
                      computers={why !== "full"}
                    />
                  ) : null}
                </>
              )}
            </div>
          )}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        {joined ? (
          <>
            <Button variant="outline" onClick={onRenew}>
              <T>Pair another</T>
            </Button>
            <Button onClick={onClose}>
              <T>Done</T>
            </Button>
          </>
        ) : (
          <>
            {onBack ? (
              <Button variant="outline" onClick={onBack}>
                <T context="button, goes to the previous step">Back</T>
              </Button>
            ) : null}
            {chat !== undefined && waiting && link !== null ? (
              <>
                <Button variant="outline" onClick={() => copyToClipboard(link, undefined)}>
                  {isCopied ? gt`Copied` : gt`Copy link`}
                </Button>
                <Button variant="outline" onClick={onRenew}>
                  <T>New code</T>
                </Button>
              </>
            ) : pairing.state === "connecting" ? (
              <Button variant="outline" onClick={onRenew}>
                <T>New code</T>
              </Button>
            ) : null}
          </>
        )}
      </DialogFooter>
    </>
  );
}
