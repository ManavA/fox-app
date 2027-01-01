import { Alert, AlertDescription } from "../ui/alert";
import type { AuthSessionState } from "@t3tools/contracts/auth";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import React, { startTransition, useEffect, useEffectEvent, useRef, useState } from "react";

import { cancelJoin, computerName, joinOverRelay } from "../../connection/computerTunnel";
import { connectPairing } from "../../connection/onboarding";
import {
  peekPairingTokenFromUrl,
  stripPairingTokenFromUrl,
  submitServerAuthCredential,
} from "../../environments/primary";
import { lostHostedPairingRequest, takeHostedPairingRequest } from "../../hostedPairing";
import { JoinRefused, type JoinRefusal } from "@t3tools/shared/foxLink/browserLink";
import { getPairingTokenFromUrl, resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { useAtomCommand } from "../../state/use-atom-command";
import type { MessageResolver } from "../../i18n/messages";

/** The token itself, also when the whole link was pasted into the field. */
const pairingTokenIn = (value: string) =>
  (URL.canParse(value) ? getPairingTokenFromUrl(new URL(value)) : null) ?? value;

export function PairingPendingSurface() {
  const gt = useGT();
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Pairing with this computer`}
        description={gt`Validating the pairing link and preparing your session.`}
      />
    </StandalonePage>
  );
}

export function PairingRouteSurface({
  auth,
  initialErrorMessage,
  onAuthenticated,
}: {
  auth: AuthSessionState["auth"];
  initialErrorMessage?: string;
  onAuthenticated: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [autoPairToken] = useState(peekPairingTokenFromUrl);
  const [credential, setCredential] = useState(autoPairToken ?? "");
  const [errorMessage, setErrorMessage] = useState(initialErrorMessage ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const autoSubmitAttemptedRef = useRef(false);

  const submitCredential = async (nextCredential: string) => {
    setIsSubmitting(true);
    setErrorMessage("");

    const submitError = await submitServerAuthCredential(nextCredential).then(
      () => null,
      (error) => errorMessageFromUnknown(error, messages),
    );

    setIsSubmitting(false);

    if (submitError) {
      setErrorMessage(submitError);
      return;
    }

    startTransition(() => {
      onAuthenticated();
    });
  };

  const handleSubmit = async (event?: React.SubmitEvent<HTMLFormElement>) => {
    event?.preventDefault();
    await submitCredential(pairingTokenIn(credential));
  };

  const autoSubmit = useEffectEvent((token: string) => {
    void submitCredential(token);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- strips the pairing token from the URL and submits it once when the route carries one
  useEffect(() => {
    if (!autoPairToken || autoSubmitAttemptedRef.current) {
      return;
    }

    autoSubmitAttemptedRef.current = true;
    stripPairingTokenFromUrl();
    autoSubmit(autoPairToken);
  }, [autoPairToken]);

  // A link pasted into the address bar of this page changes only its hash, which reloads nothing.
  const followLink = useEffectEvent(() => {
    const token = peekPairingTokenFromUrl();
    if (token === null || isSubmitting) return;
    stripPairingTokenFromUrl();
    setCredential(token);
    void submitCredential(token);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for a pairing link opened in this same page
  useEffect(() => {
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, []);

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Pair with this computer`}
        description={describeAuthGate(auth.bootstrapMethods, messages)}
      />

      <form className="mt-6 space-y-4" onSubmit={(event) => void handleSubmit(event)}>
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="pairing-token">
            <T>Pairing token</T>
          </label>
          <Input
            id="pairing-token"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            disabled={isSubmitting}
            nativeInput
            onChange={(event) => setCredential(event.currentTarget.value)}
            placeholder={gt`Paste a one-time token or pairing secret`}
            spellCheck={false}
            data-broadcast-field
            value={credential}
          />
        </div>

        {errorMessage ? (
          <Alert variant="error">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button disabled={isSubmitting} size="sm" type="submit">
            {isSubmitting ? gt`Pairing...` : gt`Continue`}
          </Button>
          <Button
            disabled={isSubmitting}
            onClick={() => window.location.reload()}
            size="sm"
            variant="outline"
          >
            <T>Reload app</T>
          </Button>
        </div>
      </form>

      <div className="mt-6 rounded-lg border border-border/70 bg-background/55 px-3 py-3 text-xs leading-relaxed text-muted-foreground">
        {describeSupportedMethods(auth.bootstrapMethods, messages)}
      </div>
    </StandalonePage>
  );
}

const JOIN_REFUSED: Record<JoinRefusal, string> = {
  used: msg(
    "This code was already used or withdrawn. Make a new code on the computer and scan it.",
  ),
  full: msg(
    "That computer already has 20 browsers. Remove one there in Settings, under Sharing & access, then make a new code.",
  ),
  limit: msg(
    "The relay asks to wait, mostly because its limit for today is reached. Try again later.",
  ),
  unreachable: msg(
    "The computer did not answer. Check that Fox is open there, or make a new code.",
  ),
};

export function HostedPairingRouteSurface({
  nextPath = "/",
  onPaired,
}: {
  /** The linked chat or the start page. */
  readonly nextPath?: string;
  readonly onPaired?: () => void;
}) {
  const m = useMessages();
  const connectPairingEnvironment = useAtomCommand(connectPairing, {
    reportFailure: false,
  });
  const [request] = useState(takeHostedPairingRequest);
  // The origin shows the scheme along with the host.
  const [origin] = useState(() => {
    if (!request) return null;
    if (request.invitation) return URL.parse(request.invitation.relay)?.origin ?? null;
    try {
      return new URL(
        resolveRemotePairingTarget({ host: request.host, pairingCode: request.token }).httpBaseUrl,
      ).origin;
    } catch {
      return null;
    }
  });
  const gt = useGT();
  const [status, setStatus] = useState<"confirm" | "named" | "pairing" | "paired" | "error">(
    origin ? "confirm" : "error",
  );
  const [message, setMessage] = useState(() =>
    origin
      ? request?.invitation
        ? m(msg("This browser can then use Fox there. Continue only if you made this code."))
        : m(msg("This link adds a backend to this browser. Continue only if you trust it."))
      : request
        ? m(msg("This pairing link has an invalid backend host."))
        : lostHostedPairingRequest()
          ? m(msg("This page was loaded again, so the code is gone. Scan the code again."))
          : m(msg("This pairing link is missing its backend host or token.")),
  );
  const [canRetry, setCanRetry] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const firstStatusRef = useRef(status);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the button that had the focus is gone with the last step
  useEffect(() => {
    if (status !== firstStatusRef.current) titleRef.current?.focus();
  }, [status]);
  // Nothing is sent to the link's host until the user confirms.
  const tokenSubmittedRef = useRef(false);
  /** The relay's code works once, so a second try keeps the address it gave. */
  const joinedHostRef = useRef<string | null>(null);
  const [computer, setComputer] = useState<string | null>(null);

  const submitHostedPairingRequest = async () => {
    if (!request) {
      setStatus("error");
      setMessage(gt`This pairing link is missing its backend host or token.`);
      setCanRetry(false);
      return;
    }

    if (tokenSubmittedRef.current) {
      setStatus("error");
      setMessage(
        gt`This one-time pairing token was already submitted. Request a new pairing link.`,
      );
      setCanRetry(false);
      return;
    }

    setStatus("pairing");
    setMessage(gt`Connecting to this backend.`);
    setCanRetry(false);
    tokenSubmittedRef.current = true;
    stripPairingTokenFromUrl();

    if (request.invitation && computer === null) {
      try {
        joinedHostRef.current ??= await joinOverRelay(request.invitation);
        setComputer(await computerName(joinedHostRef.current));
      } catch (cause) {
        tokenSubmittedRef.current = false;
        setStatus("error");
        const why = cause instanceof JoinRefused ? cause.why : "unreachable";
        setCanRetry(why === "unreachable" || why === "limit");
        setMessage(m(JOIN_REFUSED[why]));
        return;
      }
      // Anybody can make a code. Only the name shows whose computer it is, so ask before signing in.
      tokenSubmittedRef.current = false;
      setStatus("named");
      setMessage(gt`This computer answered. Continue only if it is yours.`);
      return;
    }
    const result = await connectPairingEnvironment({
      host: joinedHostRef.current ?? request.host,
      pairingCode: request.token,
    });
    if (result._tag === "Success") {
      onPaired?.();
      setStatus("paired");
      setMessage(
        request.label
          ? gt`${{ environment: request.label }} is saved in this browser.`
          : gt`The computer is saved in this browser.`,
      );
      return;
    }

    tokenSubmittedRef.current = false;
    setStatus("error");
    setCanRetry(true);
    setMessage(
      gt`${{ error: errorMessageFromUnknown(squashAtomCommandFailure(result), m) }} If the backend accepted this one-time token, request a new pairing link before retrying.`,
    );
  };

  const cancel = async () => {
    stripPairingTokenFromUrl();
    if (joinedHostRef.current !== null) {
      await cancelJoin(joinedHostRef.current).catch(() => undefined);
    }
    window.location.href = "/";
  };
  const cancelButton = (
    <Button size="sm" variant="outline" onClick={() => void cancel()}>
      <T>Cancel</T>
    </Button>
  );

  return (
    <StandalonePage>
      <StandalonePageHeader
        titleRef={titleRef}
        announce={status === "error" ? "alert" : "status"}
        title={
          status === "paired"
            ? request?.invitation
              ? gt`Connected to the computer`
              : gt`Backend paired`
            : status === "error"
              ? gt`Pairing failed`
              : status === "confirm"
                ? request?.invitation
                  ? gt`Connect to this computer?`
                  : gt`Add this backend?`
                : status === "named"
                  ? gt`Use ${{ computer }}?`
                  : gt`Pairing backend`
        }
        description={message}
      />

      {request ? (
        <div className="mt-5 rounded-lg border border-border/70 bg-background/55 px-3 py-3 text-xs leading-relaxed text-muted-foreground">
          {request.invitation ? (
            <T>
              Relay:{" "}
              <span className="font-mono text-foreground/80">
                <Var>{origin ?? request.host}</Var>
              </span>
              . Encrypted between this browser and your computer. The relay cannot read it. You
              trust the site that serves this page.
            </T>
          ) : (
            <T>
              Host:{" "}
              <span className="font-mono text-foreground/80">
                <Var>{origin ?? request.host}</Var>
              </span>
            </T>
          )}
        </div>
      ) : null}

      {status === "error" && request && !request.invitation ? (
        <Alert variant="error" className="mt-5">
          <AlertDescription>
            <T>
              Verify the backend is reachable from this browser, supports CORS for hosted clients,
              and is served over HTTPS when opening this page from HTTPS.
            </T>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-2">
        {status === "confirm" || status === "named" ? (
          <>
            <Button size="sm" onClick={() => void submitHostedPairingRequest()}>
              {status === "named" ? (
                <T>Continue</T>
              ) : request?.invitation ? (
                <T>Connect</T>
              ) : (
                <T>Add backend</T>
              )}
            </Button>
            {cancelButton}
          </>
        ) : status === "pairing" ? (
          <Button disabled size="sm">
            <T>Pairing...</T>
          </Button>
        ) : canRetry ? (
          <>
            <Button size="sm" onClick={() => void submitHostedPairingRequest()}>
              <T>Try again</T>
            </Button>
            {cancelButton}
          </>
        ) : null}
        {status === "paired" ? (
          <Button size="sm" variant="outline" onClick={() => (window.location.href = nextPath)}>
            {import.meta.env.FOX_LINK_WEB_BUILD && nextPath !== "/" ? (
              m(msg("Open chat"))
            ) : (
              <T>Open app</T>
            )}
          </Button>
        ) : null}
      </div>
    </StandalonePage>
  );
}

function errorMessageFromUnknown(error: unknown, m: M): string {
  const detail = errorDisplayMessage(error, m);
  if (detail !== null) return detail;

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return m(msg("Authentication failed."));
}

function describeAuthGate(
  bootstrapMethods: ReadonlyArray<string>,
  resolve: MessageResolver,
): string {
  if (bootstrapMethods.includes("desktop-bootstrap")) {
    return resolve(
      msg("This computer expects a trusted pairing credential before the app can connect."),
    );
  }

  return resolve(msg("Enter a pairing token to start a session with this computer."));
}

function describeSupportedMethods(
  bootstrapMethods: ReadonlyArray<string>,
  resolve: MessageResolver,
): string {
  if (
    bootstrapMethods.includes("desktop-bootstrap") &&
    bootstrapMethods.includes("one-time-token")
  ) {
    return resolve(
      msg(
        "Desktop-managed pairing and one-time pairing tokens are both accepted for this computer.",
      ),
    );
  }

  if (bootstrapMethods.includes("desktop-bootstrap")) {
    return resolve(
      msg(
        "This computer is desktop-managed. Open it from the desktop app or paste a bootstrap credential if one was issued explicitly.",
      ),
    );
  }

  return resolve(
    msg(
      "This computer accepts one-time pairing tokens. Pairing links can open this page directly, or you can paste the token here.",
    ),
  );
}
