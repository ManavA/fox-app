import {
  delegatableScopes,
  resolveDirectPairingUrl,
  selectedPairingScopes,
} from "@t3tools/client-runtime/environment-access";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PhoneAlertAddress, PhoneAlertPhone } from "@t3tools/contracts/phoneAlerts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "../../env";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { authEnvironment } from "../../state/auth";
import { phoneAlertsEnvironment } from "../../state/phoneAlerts";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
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
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

type PhoneKind = "iphone" | "android";
type MissingAddress = Exclude<PhoneAlertAddress, { readonly state: "ready" }>;

const TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";
const TAILSCALE_DNS_URL = "https://login.tailscale.com/admin/dns";

/** From an address the phone can open to a test message that arrived. `children` are the phones. */
export function PhoneSetupDialog({
  environmentId,
  phones,
  open,
  onOpenChange,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly phones: ReadonlyArray<PhoneAlertPhone>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Alerts on your phone</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Fox sends each message encrypted, through the push service of the phone's browser:
              Google's for Chrome, Apple's for an iPhone. You need no account with them for this.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {open ? (
            <Steps environmentId={environmentId} phones={phones}>
              {children}
            </Steps>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function Steps({
  environmentId,
  phones,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly phones: ReadonlyArray<PhoneAlertPhone>;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [kind, setKind] = useState<PhoneKind>("iphone");
  const address = useEnvironmentQuery(
    phoneAlertsEnvironment.address({ environmentId, input: {} }),
  ).data;
  // The page's own address works too, such as behind another HTTPS proxy.
  const url =
    address?.state === "ready"
      ? address.url
      : !isElectron && location.protocol === "https:"
        ? `${location.origin}/`
        : null;
  const [phonesBefore] = useState(() => new Set(phones.map((phone) => phone.id)));
  const added = phones.some((phone) => !phonesBefore.has(phone.id));
  return (
    <div className="flex flex-col gap-6">
      <Step
        number={1}
        done={url !== null}
        title={gt`An address with HTTPS that the phone can open`}
      >
        {url !== null ? (
          <code data-broadcast-private className="break-all text-xs">
            {url}
          </code>
        ) : address === null || address.state === "ready" ? (
          <Spinner />
        ) : (
          <MissingAddressHelp address={address} />
        )}
      </Step>
      {url === null ? null : (
        <>
          <Step number={2} done={added} title={gt`On the phone`}>
            <ToggleGroup
              aria-label={gt`Kind of phone`}
              value={[kind]}
              onValueChange={([next]) => {
                if (next === "iphone" || next === "android") setKind(next);
              }}
            >
              <Toggle value="iphone">iPhone</Toggle>
              <Toggle value="android">Android</Toggle>
            </ToggleGroup>
            <PhoneSteps
              environmentId={environmentId}
              kind={kind}
              url={url}
              needsTailscale={address?.state === "ready"}
            />
          </Step>
          <Step
            number={3}
            done={phones.some((phone) => phone.confirmedAt !== null)}
            title={gt`Send a test message`}
          >
            {phones.length === 0 ? (
              <p className="text-muted-foreground">
                <T>The phone appears here once you turned alerts on there.</T>
              </p>
            ) : (
              <ul className="flex flex-col gap-2">{children}</ul>
            )}
          </Step>
        </>
      )}
    </div>
  );
}

function Step({
  number,
  done,
  title,
  children,
}: {
  readonly number: number;
  readonly done: boolean;
  readonly title: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <section className="flex gap-3">
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium",
          done ? "border-success text-success" : "text-muted-foreground",
        )}
      >
        {done ? <CheckIcon role="img" aria-label={gt`Done`} className="size-3.5" /> : number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-3 text-sm">
        <h3 className="font-medium">{title}</h3>
        {children}
      </div>
    </section>
  );
}

function MissingAddressHelp({ address }: { readonly address: MissingAddress }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  switch (address.state) {
    case "no-tailscale":
      return (
        <>
          <p>
            <T>
              Fox has no HTTPS address yet. Tailscale, a free app, gives this computer one that only
              your own devices can open. Install it here and on the phone, and sign in to the same
              account on both.
            </T>
          </p>
          <ExternalButton url={TAILSCALE_DOWNLOAD_URL}>
            <T>Get Tailscale</T>
          </ExternalButton>
        </>
      );
    case "tailscale-off":
      return (
        <p>
          <T>
            Tailscale is on this computer but not connected. Open it, sign in and turn it on. This
            page notices by itself.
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
          <ExternalButton url={TAILSCALE_DNS_URL}>
            <T>Open Tailscale's DNS page</T>
          </ExternalButton>
        </>
      );
    case "not-shared":
      return (
        <>
          <p>
            {isElectron
              ? gt`Tailscale is ready. Now let it share Fox with your own devices: turn on Tailscale HTTPS under Sharing & access.`
              : gt`Tailscale is ready. Now let it share Fox with your own devices: run this command on the computer that runs Fox. If Linux refuses it, put sudo in front.`}
          </p>
          {isElectron ? (
            <Button size="sm" variant="outline" render={<Link to="/settings/access" />}>
              <T>Open Sharing & access</T>
            </Button>
          ) : (
            <div className="flex w-full items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">
              <code className="min-w-0 flex-1 break-all text-xs">{address.command}</code>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => copyToClipboard(address.command, undefined)}
              >
                {isCopied ? gt`Copied` : gt`Copy`}
              </Button>
            </div>
          )}
        </>
      );
  }
}

function ExternalButton({ url, children }: { readonly url: string; readonly children: ReactNode }) {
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

function PhoneSteps({
  environmentId,
  kind,
  url,
  needsTailscale,
}: {
  readonly environmentId: EnvironmentId;
  readonly kind: PhoneKind;
  readonly url: string;
  readonly needsTailscale: boolean;
}) {
  const gt = useGT();
  const canPair = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const scopes = selectedPairingScopes(
    null,
    delegatableScopes(useEnvironmentSessionState(environmentId).data),
  );
  const createCode = useAtomCommand(authEnvironment.createPairingCredential);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const makeCode = async () => {
    setBusy(true);
    const result = await createCode({
      environmentId,
      input: { label: gt`Phone`, scopes },
    });
    if (result._tag === "Success") setCode(result.value.credential);
    setBusy(false);
  };
  if (!canPair) {
    return (
      <p className="text-muted-foreground">
        <T>This connection may not add devices. Open this page on the computer that runs Fox.</T>
      </p>
    );
  }
  return (
    <div className="flex w-full flex-col gap-4 sm:flex-row">
      <ol className="flex min-w-0 flex-1 list-decimal flex-col gap-2 ps-4 marker:text-muted-foreground">
        {needsTailscale ? (
          <li>
            <T>Install Tailscale on the phone and sign in to the same account.</T>
          </li>
        ) : null}
        <li>
          <T>Scan the code with the phone's camera and open the page.</T>
        </li>
        {kind === "iphone" ? (
          <>
            <li>
              <T>In Safari, tap Share, then Add to Home Screen. You need iOS 16.4 or later.</T>
            </li>
            <li>
              <T>Open Fox from the Home Screen and enter this pairing token:</T>{" "}
              {code === null ? null : (
                <code data-broadcast-private className="font-medium select-all">
                  {code}
                </code>
              )}
            </li>
          </>
        ) : null}
        <li>
          <T>
            On the phone, open Settings, General, and press Turn on for this phone. Allow
            notifications.
          </T>
        </li>
      </ol>
      <div className="flex shrink-0 flex-col items-center gap-2">
        {code === null ? (
          <Button disabled={busy} onClick={() => void makeCode()}>
            <T>Show the code</T>
          </Button>
        ) : (
          <>
            <div className="rounded-xl bg-white p-3">
              <QRCodeSvg
                // On an iPhone the page signs in only once it runs from the Home Screen, which
                // shares nothing with Safari. So the code must not use up the token there.
                value={kind === "iphone" ? url : resolveDirectPairingUrl(url, code)}
                size={148}
                level="M"
                marginSize={1}
                title={gt`Address of Fox for the phone`}
              />
            </div>
            <p className="max-w-40 text-center text-xs text-muted-foreground">
              <T>Works once, for five minutes.</T>
            </p>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => void makeCode()}>
              <T>New code</T>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
