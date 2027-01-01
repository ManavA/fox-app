import {
  pairAccessLabels,
  pairComputerDetails,
  pairedComputerProblems,
  pairedComputerStatus,
  pairingFailureText,
  removedWhileOffText,
  theirAccessTexts,
} from "@t3tools/client-runtime/state/pairing";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type NearbyComputer,
  PairAccess,
  pairAccessRank,
  type PairedComputer,
  PairingError,
  type PairingJoinInput,
  type PairingStep,
} from "@t3tools/contracts/pairing";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { getMessages, msg, T, useGT, useMessages } from "gt-react";
import { type ReactNode, useEffect, useEffectEvent, useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { readLocalApi } from "~/localApi";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { pairingEnvironment } from "~/state/pairing";
import { useLinksFollowPairing } from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "../../textDirection";
import { formatShortTimestamp } from "../../timestampFormat";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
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
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { MemorySyncSettings } from "./MemorySyncSettings";
import { PairingRelaySettings, usesRelay } from "./PairingRelaySettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const isPairingError = Schema.is(PairingError);
const ANOTHER_ADDRESS = "";

const accessDescriptions = {
  memory: msg(
    "Shares project notes once memory sync is on. Each computer can also change and delete the shared notes. No chats, no agents.",
  ),
  workers: msg(
    "Agents on each computer can also start workers on the other one and read its chats.",
  ),
  "full-access": msg("Agents on each computer can also act as you on the other one."),
} satisfies Record<PairAccess, string>;

/** Only the app on the Mac itself can open that page. */
function useOpenLocalNetworkSettings(environmentId: EnvironmentId) {
  const gt = useGT();
  const here = usePrimaryEnvironmentId() === environmentId;
  if (!here || window.desktopBridge === undefined) return undefined;
  return () =>
    void readLocalApi()
      ?.shell.openSystemSettings("local-network")
      .catch(() =>
        toastManager.add({
          type: "error",
          title: gt`Could not open System Settings`,
          description: gt`Open Privacy & Security, Local Network yourself.`,
        }),
      );
}

function LocalNetworkButton({ onOpen }: { readonly onOpen: (() => void) | undefined }) {
  return onOpen === undefined ? null : (
    <Button size="xs" variant="outline" onClick={onOpen}>
      <T>Open System Settings</T>
    </Button>
  );
}

export function PairedComputersSettings({
  environmentId,
  environmentLabel,
  isSearchTarget,
  pairing,
  onPairingChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly isSearchTarget: boolean;
  /** The page asked to pair a computer with this one. */
  readonly pairing: boolean;
  readonly onPairingChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const search = useSearchableSetting()("paired-computers");
  const [busy, setBusy] = useState<EnvironmentId | null>(null);
  const state = useEnvironmentQuery(pairingEnvironment.state({ environmentId, input: {} }), m);
  useLinksFollowPairing(environmentId, state.data?.computers);
  const setAccess = useAtomCommand(pairingEnvironment.setAccess);
  const setSendsWork = useAtomCommand(pairingEnvironment.setSendsWork);
  const setAnswersWork = useAtomCommand(pairingEnvironment.setAnswersWork);
  const remove = useAtomCommand(pairingEnvironment.remove);
  const cancel = useAtomCommand(pairingEnvironment.cancel);
  const computers = state.data?.computers ?? [];
  const relay = state.data?.relay;
  const unreachable = computers.find((computer) => computer.status === "off" || computer.oneWay);
  const openLocalNetwork = useOpenLocalNetworkSettings(environmentId);

  const removeComputer = async ({ environmentId: computer, label, access }: PairedComputer) => {
    const question = gt`Remove ${{ label }}? Neither computer can use the other one afterwards. Its work here stops.`;
    const confirmed = await requestConfirmDialog(
      access === "full-access"
        ? `${question} ${gt`It had full access, so also check Sharing & access for devices it added.`}`
        : question,
      { variant: "destructive", confirmLabel: gt`Remove` },
    );
    if (!confirmed) return;
    setBusy(computer);
    const result = await remove({ environmentId, input: { environmentId: computer } });
    setBusy(null);
    if (result._tag !== "Success" || result.value.toldThere) return;
    const messages = await getMessages();
    toastManager.add(
      stackedThreadToast({ type: "info", title: messages(removedWhileOffText(label)) }),
    );
  };

  const lastStep = state.data?.step.step;
  const startPairing = useEffectEvent(() => {
    // What the last pairing ended with is not where a new one starts.
    if (lastStep === "paired" || lastStep === "failed") void cancel({ environmentId, input: {} });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the finished pairing on the server when a new one begins
  useEffect(() => {
    if (pairing) startPairing();
  }, [pairing]);

  return (
    <SettingsSection
      {...(isSearchTarget ? { id: search.id } : {})}
      title={
        environmentLabel === null ? (
          search.title
        ) : (
          <>
            {search.title}
            {" · "}
            <span dir={textDirection(environmentLabel)}>{environmentLabel}</span>
          </>
        )
      }
    >
      {state.error ? (
        <SettingsRow title={gt`Could not load paired computers`} description={state.error} />
      ) : computers.length === 0 ? (
        <SettingsRow
          title={gt`No paired computers`}
          description={gt`Pair your other computers to share memory and workers.`}
        />
      ) : (
        computers.map((computer) => (
          <PairedComputerRow
            key={computer.environmentId}
            computer={computer}
            busy={busy === computer.environmentId}
            onAccess={(access) =>
              void setAccess({
                environmentId,
                input: { environmentId: computer.environmentId, access },
              })
            }
            onSendsWork={(sendsWork) =>
              void setSendsWork({
                environmentId,
                input: { environmentId: computer.environmentId, sendsWork },
              })
            }
            onAnswersWork={(answersWork) =>
              void setAnswersWork({
                environmentId,
                input: { environmentId: computer.environmentId, answersWork },
              })
            }
            onRemove={() => void removeComputer(computer)}
            onOpenLocalNetwork={openLocalNetwork}
            relayFallback={
              relay?.on === false && computer === unreachable ? (
                <RelayOptIn environmentId={environmentId} enabled={false} />
              ) : null
            }
          />
        ))
      )}
      {computers.length === 0 ? null : (
        <MemorySyncSettings environmentId={environmentId} computers={computers} />
      )}
      {state.data?.relay === undefined || !usesRelay(computers.length, state.data.relay) ? null : (
        <PairingRelaySettings
          environmentId={environmentId}
          relay={state.data.relay}
          phonesOnly={computers.length === 0}
        />
      )}
      {pairing ? (
        <PairingDialog
          environmentId={environmentId}
          step={state.data?.step ?? { step: "idle" }}
          computers={computers}
          onClose={() => onPairingChange(false)}
        />
      ) : null}
    </SettingsSection>
  );
}

export function PairedComputerRow({
  computer,
  busy,
  onAccess,
  onSendsWork,
  onAnswersWork,
  onRemove,
  onOpenLocalNetwork,
  relayFallback,
}: {
  readonly computer: PairedComputer;
  readonly busy: boolean;
  readonly onAccess: (access: PairAccess) => void;
  readonly onSendsWork: (sendsWork: boolean) => void;
  readonly onAnswersWork: (answersWork: boolean) => void;
  readonly onRemove: () => void;
  /** Left out where the page cannot be opened from. */
  readonly onOpenLocalNetwork?: (() => void) | undefined;
  readonly relayFallback?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = pairedComputerStatus(computer, m, useNowMinute());
  const { label, access, pairedAs, theirAccess, sendsWork, answersWork } = computer;
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <ConnectionStatusDot
              tooltipText={status}
              dotClassName={
                computer.status === "on"
                  ? "bg-success"
                  : computer.status === "removed" || computer.status === "other_version"
                    ? "bg-destructive"
                    : "bg-muted-foreground/30"
              }
              pingClassName={null}
            />
            <h3 className="text-sm font-medium text-foreground" dir={textDirection(label)}>
              {label}
            </h3>
          </div>
          <p className="text-xs text-muted-foreground">
            {status} · {pairComputerDetails(computer)}
          </p>
          {pairedComputerProblems(computer, m).map((problem) => (
            <p key={problem} className="text-xs text-warning-foreground">
              {problem}
            </p>
          ))}
          {computer.localNetworkBlocked === true ? (
            <LocalNetworkButton onOpen={onOpenLocalNetwork} />
          ) : null}
          {relayFallback}
          {pairedAs === label ? null : (
            <p className="text-xs text-warning-foreground">
              {gt`You paired it as ${{ name: pairedAs }}.`}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{m(theirAccessTexts[theirAccess])}</p>
          <label className="flex w-fit items-center gap-2 text-xs">
            <Switch checked={sendsWork} disabled={busy} onCheckedChange={onSendsWork} />
            <T>My work may go there</T>
          </label>
          {/* It can start no workers here with memory alone. An older server has no such switch. */}
          {access === "memory" || answersWork === undefined ? null : (
            <label className="flex w-fit items-center gap-2 text-xs">
              <Switch checked={answersWork} disabled={busy} onCheckedChange={onAnswersWork} />
              {gt`${{ label }} may answer for the workers it starts here`}
            </label>
          )}
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
          <Select
            value={access}
            disabled={busy}
            onValueChange={(next) => {
              if (next !== null && next !== access) onAccess(next as PairAccess);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`What ${{ label }} may do here`}>
              <SelectValue>{m(pairAccessLabels[access])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {PairAccess.literals.map((option) => (
                <SelectItem key={option} value={option}>
                  {m(pairAccessLabels[option])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button size="xs" variant="destructive-outline" disabled={busy} onClick={onRemove}>
            <T>Remove</T>
          </Button>
        </div>
      </div>
    </div>
  );
}

function PairingDialog({
  environmentId,
  step,
  computers,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly step: PairingStep;
  readonly computers: ReadonlyArray<PairedComputer>;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const mac = useEnvironment(environmentId)?.serverConfig?.environment.platform.os === "darwin";
  const openLocalNetwork = useOpenLocalNetworkSettings(environmentId);
  // The first look makes macOS ask for the local network, so the person reads about it before.
  const [looking, setLooking] = useState(false);
  const nearby = useEnvironmentQuery(
    looking && step.step === "idle"
      ? pairingEnvironment.nearby({ environmentId, input: {} })
      : null,
    m,
  );
  const quiet = { reportFailure: false } as const;
  const showCode = useAtomCommand(pairingEnvironment.showCode, quiet);
  const join = useAtomCommand(pairingEnvironment.join, quiet);
  const confirm = useAtomCommand(pairingEnvironment.confirm, quiet);
  const cancel = useAtomCommand(pairingEnvironment.cancel, quiet);
  const [failure, setFailure] = useState<Parameters<typeof pairingFailureText>[0] | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (result: ReturnType<typeof showCode>) => {
    setBusy(true);
    setFailure(null);
    const done = await result;
    setBusy(false);
    if (done._tag !== "Failure" || isAtomCommandInterrupted(done)) return;
    const cause = squashAtomCommandFailure(done);
    setFailure(isPairingError(cause) ? cause : { reason: "unreachable" });
  };
  const leave = () => void cancel({ environmentId, input: {} });
  return (
    <PairingSteps
      step={step}
      computers={computers}
      nearby={nearby.data ?? []}
      problem={failure === null ? null : pairingFailureText(failure, m)}
      mac={mac}
      onOpenLocalNetwork={failure?.reason === "local_network" ? openLocalNetwork : undefined}
      busy={busy}
      onEnterCode={() => setLooking(true)}
      onShowCode={() => void run(showCode({ environmentId, input: {} }))}
      onJoin={(input) => void run(join({ environmentId, input }))}
      onConfirm={(access) => void run(confirm({ environmentId, input: { access } }))}
      onCancel={leave}
      onClose={() => {
        leave();
        onClose();
      }}
    />
  );
}

interface PairingStepsProps {
  readonly step: PairingStep;
  readonly computers?: ReadonlyArray<PairedComputer>;
  readonly nearby: ReadonlyArray<NearbyComputer>;
  readonly problem: string | null;
  /** This computer is a Mac, where macOS asks before Fox may use the local network. */
  readonly mac?: boolean;
  /** There when macOS seems to be the problem and its page can be opened from here. */
  readonly onOpenLocalNetwork?: (() => void) | undefined;
  readonly busy: boolean;
  readonly onEnterCode?: () => void;
  readonly onShowCode: () => void;
  readonly onJoin: (input: PairingJoinInput) => void;
  readonly onConfirm: (access: PairAccess) => void;
  readonly onCancel: () => void;
  readonly onClose: () => void;
}

export function PairingSteps(props: PairingStepsProps) {
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
    >
      <DialogPopup>
        <PairingStepContent {...props} />
      </DialogPopup>
    </Dialog>
  );
}

function PairingStepContent({
  step,
  computers = [],
  nearby,
  problem,
  mac = false,
  onOpenLocalNetwork,
  busy,
  onEnterCode,
  onShowCode,
  onJoin,
  onConfirm,
  onCancel,
  onClose,
}: PairingStepsProps) {
  const m = useMessages();
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [entering, setEntering] = useState(false);
  switch (step.step) {
    case "idle":
      return entering ? (
        <EnterCode
          nearby={nearby}
          problem={problem}
          help={<LocalNetworkButton onOpen={onOpenLocalNetwork} />}
          busy={busy}
          onJoin={onJoin}
        />
      ) : (
        <StepLayout
          title={gt`Pair a computer`}
          description={gt`Show a code on one computer and enter it on the other one.`}
          problem={problem}
        >
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" disabled={busy} onClick={onShowCode}>
              <T>Show a code</T>
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setEntering(true);
                onEnterCode?.();
              }}
            >
              <T>Enter a code</T>
            </Button>
          </div>
          {mac ? (
            <p className="text-xs text-muted-foreground">
              <T>
                macOS may then ask whether Fox can find devices on your local network. Choose Allow,
                or this Mac cannot reach the other computer.
              </T>
            </p>
          ) : null}
        </StepLayout>
      );
    case "code":
      return (
        <StepLayout
          title={gt`Enter this code on the other computer`}
          description={gt`There, open Settings, Computers, Add a computer. The code works once, until ${{ time: formatShortTimestamp(DateTime.formatIso(step.expiresAt), timestampFormat) }}.`}
          problem={problem}
        >
          <p className="text-center font-mono text-2xl font-semibold tracking-wider select-all">
            {step.code.match(/.{1,4}/g)?.join("-")}
          </p>
          <p className="text-center text-xs text-muted-foreground select-all">
            {step.addresses.join(", ")}
          </p>
        </StepLayout>
      );
    case "confirm":
      return (
        <ConfirmPair
          key={`${step.digits}:${step.asked}`}
          step={step}
          problem={problem}
          busy={busy}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      );
    case "paired": {
      const paired = computers.find((one) => one.environmentId === step.environmentId);
      return (
        <StepLayout
          title={paired ? gt`Paired with ${{ label: paired.label }}` : gt`Paired`}
          description={gt`The two computers now know each other.`}
          problem={null}
          footer={
            <Button onClick={onClose}>
              <T>Done</T>
            </Button>
          }
        />
      );
    }
    case "failed":
      return (
        <StepLayout
          title={gt`Not paired`}
          problem={pairingFailureText(step, m)}
          footer={
            <Button onClick={onCancel}>
              <T>Try again</T>
            </Button>
          }
        />
      );
  }
}

function StepLayout({
  title,
  description,
  problem,
  help,
  footer,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly problem: string | null;
  readonly help?: ReactNode;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description === undefined ? null : <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          {children}
          {problem === null ? null : (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          {help}
        </div>
      </DialogPanel>
      {footer === undefined ? null : <DialogFooter>{footer}</DialogFooter>}
    </>
  );
}

function EnterCode({
  nearby,
  problem,
  help,
  busy,
  onJoin,
}: {
  readonly nearby: ReadonlyArray<NearbyComputer>;
  readonly problem: string | null;
  readonly help: ReactNode;
  readonly busy: boolean;
  readonly onJoin: (input: PairingJoinInput) => void;
}) {
  const gt = useGT();
  const [picked, setPicked] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [typed, setTyped] = useState("");
  const listId = useId();
  // Any device can announce a name, so the person picks. Nothing is chosen for them.
  const choice = nearby.length === 0 ? ANOTHER_ADDRESS : picked;
  const address = choice === ANOTHER_ADDRESS ? typed.trim() : (choice ?? "");
  const ready = code.trim() !== "" && address !== "" && !busy;
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onJoin({ code: code.trim(), address });
      }}
    >
      <StepLayout
        title={gt`Enter the code`}
        problem={problem}
        help={help}
        footer={
          <Button type="submit" disabled={!ready}>
            {busy ? <T>Connecting…</T> : <T>Next</T>}
          </Button>
        }
      >
        {nearby.length === 0 ? null : (
          <div className="space-y-2">
            <span id={listId} className="text-xs font-medium">
              <T>Computer</T>
            </span>
            <RadioGroup value={choice} onValueChange={setPicked} aria-labelledby={listId}>
              {nearby.map(({ computer, address: at }) => (
                <label key={at} className="flex items-center gap-2 text-sm">
                  <Radio value={at} />
                  <span dir={textDirection(computer.label)}>{computer.label}</span>
                  <span className="text-xs text-muted-foreground">{at}</span>
                </label>
              ))}
              <label className="flex items-center gap-2 text-sm">
                <Radio value={ANOTHER_ADDRESS} />
                <T>Another address</T>
              </label>
            </RadioGroup>
          </div>
        )}
        <label className="block space-y-1.5 text-xs font-medium">
          <T>Code</T>
          <Input
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        {choice === ANOTHER_ADDRESS ? (
          <label className="block space-y-1.5 text-xs font-medium">
            <T>Address</T>
            <Input
              autoComplete="off"
              spellCheck={false}
              placeholder="192.168.1.5:37730"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
        ) : null}
      </StepLayout>
    </form>
  );
}

function ConfirmPair({
  step,
  problem,
  busy,
  onConfirm,
  onCancel,
}: {
  readonly step: Extract<PairingStep, { readonly step: "confirm" }>;
  readonly problem: string | null;
  readonly busy: boolean;
  readonly onConfirm: (access: PairAccess) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { other, asked, confirmed, showedCode } = step;
  const { label } = other;
  const [access, setAccess] = useState<PairAccess>(asked ?? "memory");
  const waiting = confirmed || (showedCode && asked === null);
  const most = showedCode && asked !== null ? asked : "full-access";
  return (
    <StepLayout
      title={gt`Pair with ${{ label }}?`}
      description={gt`Both computers must show the same number.`}
      problem={problem}
      footer={
        <>
          <Button variant="outline" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button disabled={waiting || busy} onClick={() => onConfirm(access)}>
            <T context="verb, pairs two computers">Pair</T>
          </Button>
        </>
      }
    >
      <div className="text-center">
        <p className="font-mono text-2xl font-semibold tracking-widest">{step.digits}</p>
        <p className="text-xs text-muted-foreground">{pairComputerDetails(other)}</p>
      </div>
      {waiting ? (
        <p role="status" className="text-center text-sm text-muted-foreground">
          {!confirmed
            ? gt`Confirm on ${{ label }} first.`
            : showedCode
              ? gt`Waiting for ${{ label }}…`
              : gt`Now confirm on ${{ label }}.`}
        </p>
      ) : (
        <RadioGroup
          value={access}
          onValueChange={(next) => setAccess(next as PairAccess)}
          aria-label={gt`What the computers may do on each other`}
        >
          {PairAccess.literals
            .filter((option) => pairAccessRank(option) <= pairAccessRank(most))
            .map((option) => (
              <label key={option} className="flex items-start gap-2 text-sm">
                <Radio value={option} className="mt-0.5" />
                <span>
                  {m(pairAccessLabels[option])}
                  <span className="block text-xs text-muted-foreground">
                    {m(accessDescriptions[option])}
                  </span>
                </span>
              </label>
            ))}
        </RadioGroup>
      )}
      {waiting ? null : (
        <p className="text-xs text-muted-foreground">
          <T>If you already share the notes of some projects, this computer gets them too.</T>
        </p>
      )}
      {!waiting && access !== "memory" ? (
        <p className="text-xs text-muted-foreground">
          <T>Groups then use both computers. Code and task text go to the other one.</T>{" "}
          {gt`${{ label }} can also answer what its own workers here ask for. You can turn that off later.`}
        </p>
      ) : null}
      {step.linked ? (
        <p className="text-xs text-warning-foreground">
          <T>
            You already linked a computer with this identity another way. That link stays as it is.
            To use the pair instead, forget the link first.
          </T>
        </p>
      ) : null}
      {step.replaces ? (
        <p className="text-xs text-warning-foreground">
          <T>
            This computer already knows one like it with another key. Pairing replaces it. Go on
            only if Fox was set up again there.
          </T>
        </p>
      ) : null}
    </StepLayout>
  );
}
