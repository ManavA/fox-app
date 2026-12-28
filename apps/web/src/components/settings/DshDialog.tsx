import { modelVendorProblem } from "@t3tools/client-runtime/model-vendors";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  CheckDshInput,
  CheckDshResult,
  SaveDshInput,
  SaveDshResult,
} from "@t3tools/contracts/dsh";
import { MODEL_VENDORS, ModelVendorError } from "@t3tools/contracts/modelVendor";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DSH_INSTALL_COMMAND,
  DSH_LABEL,
  DSH_MIN_VERSION,
  DSH_NODE_VERSION,
} from "@t3tools/shared/dsh";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { type FormEvent, useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { AgentInstallTerminal, type AgentTerminalSession } from "../AgentInstallTerminal";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";

const isModelVendorError = Schema.is(ModelVendorError);
const { keysUrl, creditUrl } = MODEL_VENDORS.deepseek;

interface DshDialogProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** Set to change the key of an added dsh. */
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly onClose: () => void;
  readonly onBack?: (() => void) | undefined;
  readonly onSaved?: ((instanceId: ProviderInstanceId) => void) | undefined;
}

/** Adds DeepSeek Harness (dsh), or changes its key: the program first, then a DeepSeek key. */
export function DshDialog({ environmentId, ...props }: DshDialogProps) {
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const options = { reportFailure: false, reportDefect: false };
  const checkDsh = useAtomCommand(serverEnvironment.checkDsh, options);
  const saveDsh = useAtomCommand(serverEnvironment.saveDsh, options);
  return (
    <DshSteps
      {...props}
      canManage={canManage}
      check={(input) => checkDsh({ environmentId, input })}
      save={(input) => saveDsh({ environmentId, input })}
      Terminal={AgentInstallTerminal}
      installSession={() => {
        const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
        return config === null
          ? null
          : {
              environmentId,
              agent: DSH_LABEL,
              cwd: config.cwd,
              command: DSH_INSTALL_COMMAND,
              keybindings: config.keybindings,
            };
      }}
    />
  );
}

export function DshSteps({
  environmentLabel,
  instanceId,
  onClose,
  onBack,
  onSaved,
  canManage,
  check: checkDsh,
  save: saveDsh,
  installSession,
  Terminal,
}: Omit<DshDialogProps, "environmentId"> & {
  readonly canManage: boolean;
  readonly check: (input: CheckDshInput) => Promise<AtomCommandResult<CheckDshResult, unknown>>;
  readonly save: (input: SaveDshInput) => Promise<AtomCommandResult<SaveDshResult, unknown>>;
  /** The terminal to install dsh in, or null before the environment has said how. */
  readonly installSession: () => AgentTerminalSession | null;
  readonly Terminal: typeof AgentInstallTerminal;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [found, setFound] = useState<CheckDshResult | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<AgentTerminalSession | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);

  const problemOf = (cause: unknown) =>
    isModelVendorError(cause)
      ? cause.reason === "wrongKey"
        ? gt`DeepSeek didn't accept this key. Run dsh web to sign in and choose a DeepSeek account model, or enter a different API key.`
        : cause.reason === "noKey"
          ? gt`Run dsh web to sign in, or enter a DeepSeek API key.`
          : cause.reason === "notSaved" || cause.reason === "unknownInstance"
            ? cause.detail
            : modelVendorProblem("deepseek", cause.reason, m)
      : gt`Couldn't reach ${{ environment: environmentLabel }}. Try again.`;

  const check = async () => {
    setBusy(true);
    setProblem(null);
    const result = await checkDsh(instanceId === undefined ? {} : { instanceId });
    setBusy(false);
    if (result._tag === "Failure") setProblem(problemOf(squashAtomCommandFailure(result)));
    else setFound(result.value);
  };
  const checkOnOpen = useEffectEvent(check);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the environment once, as the dialog opens, whether dsh is installed
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the check sets its own progress before it asks
    void checkOnOpen();
  }, []);

  const ready = found?.status === "ok";
  const editing = instanceId !== undefined || found?.instanceId !== undefined;

  const save = async () => {
    const typed = key.trim();
    if (typed === "" && !found?.hasKey && !found?.hasAccount) {
      setProblem(gt`Run dsh web to sign in, or enter a DeepSeek API key.`);
      keyRef.current?.focus();
      return;
    }
    setBusy(true);
    setProblem(null);
    const result = await saveDsh({
      ...(instanceId === undefined ? {} : { instanceId }),
      ...(typed === "" ? {} : { key: typed }),
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setProblem(problemOf(squashAtomCommandFailure(result)));
      return;
    }
    toastManager.add({
      type: result.value.noCredit ? "warning" : "success",
      title: editing
        ? gt`${{ provider: DSH_LABEL }} saved`
        : gt`${{ provider: DSH_LABEL }} added. Pick it in a new chat.`,
      ...(result.value.noCredit
        ? {
            description: gt`This DeepSeek account has no credit. Chats won't get an answer until you add some at ${{ url: creditUrl }}.`,
          }
        : {}),
    });
    onSaved?.(result.value.instanceId);
    onClose();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !canManage) return;
    if (ready) void save();
    else if (found === null || terminal !== null) void check();
    else setTerminal(installSession());
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <WizardPopup>
        <WizardHeader
          title={
            editing ? gt`Set up ${{ provider: DSH_LABEL }}` : gt`Add ${{ provider: DSH_LABEL }}`
          }
          description={
            <T>
              This is DeepSeek's own agent. To use DeepSeek models in Claude Code, choose DeepSeek
              instead.
            </T>
          }
        >
          <WizardSteps
            steps={[
              gt({ context: "wizard step, installs a program" })`Install`,
              gt({ context: "wizard step, an API key" })`Key`,
            ]}
            currentStep={ready ? 1 : 0}
            isStepDisabled={() => true}
            onStepChange={() => {}}
          />
        </WizardHeader>
        <WizardPanel>
          <form id={id} noValidate className="grid gap-4" onSubmit={submit}>
            {found === null ? (
              busy ? (
                <p className="text-sm text-muted-foreground" role="status">
                  {gt`Looking for dsh on ${{ environment: environmentLabel }}…`}
                </p>
              ) : null
            ) : ready ? (
              <div className="grid gap-2">
                <p className="text-sm text-muted-foreground">
                  {gt`dsh ${{ version: found.version ?? "" }} is installed on ${{ environment: environmentLabel }}.`}
                </p>
                <p className="text-sm text-muted-foreground">
                  {found.hasAccount
                    ? gt`Signed in with your DeepSeek account. No key is needed.`
                    : gt`Run dsh web to sign in with your DeepSeek account, or enter an API key.`}
                </p>
                {!found.hasAccount ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="justify-self-start"
                    disabled={busy}
                    onClick={() => void check()}
                  >
                    {gt`Check again`}
                  </Button>
                ) : null}
                <Label htmlFor={`${id}-key`}>{gt`${{ provider: "DeepSeek" }} API key`}</Label>
                <Input
                  ref={keyRef}
                  id={`${id}-key`}
                  type="password"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  value={key}
                  disabled={busy || !canManage}
                  aria-invalid={problem !== null}
                  aria-describedby={`${id}-help`}
                  placeholder={found.hasKey ? gt`Leave empty to keep the saved key` : undefined}
                  onChange={(event) => {
                    setProblem(null);
                    setKey(event.target.value);
                  }}
                />
                <p id={`${id}-help`} className="text-xs text-muted-foreground">
                  <T>
                    The key is kept on <Var>{environmentLabel}</Var>. Fox gives it only to dsh and
                    DeepSeek.
                  </T>{" "}
                  <a
                    href={keysUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-foreground underline underline-offset-2"
                  >
                    <T>Get a key</T>
                    <ExternalLinkIcon aria-hidden className="size-3" />
                  </a>
                </p>
              </div>
            ) : (
              <div className="grid gap-3 text-sm">
                <p role="status">
                  {found.status === "notInstalled"
                    ? gt`dsh isn't installed on ${{ environment: environmentLabel }} yet.`
                    : found.status === "tooOld"
                      ? gt`dsh ${{ version: found.version ?? "" }} is too old. Fox needs ${{ minimum: DSH_MIN_VERSION }} or newer.`
                      : gt`dsh is installed but didn't start. Check your Node.js version, then install dsh again.`}
                </p>
                <p className="text-muted-foreground">
                  {gt`Install opens a terminal with this command. It runs only after you press Enter.`}
                </p>
                <code
                  dir="ltr"
                  className="rounded-md bg-muted px-3 py-2 font-mono text-xs break-all text-foreground"
                >
                  {DSH_INSTALL_COMMAND}
                </code>
                <p className="text-xs text-muted-foreground">
                  {gt`Needs Node.js ${{ version: DSH_NODE_VERSION }} or newer, but not version 25, and about 1 GB of space.`}
                </p>
              </div>
            )}
            {problem ? (
              <p className="text-sm text-destructive" role="alert">
                {problem}
              </p>
            ) : null}
          </form>
          {!ready && terminal ? (
            <Terminal
              session={terminal}
              onCommandFinished={() => void check()}
              onClose={() => setTerminal(null)}
            />
          ) : null}
        </WizardPanel>
        <WizardFooter>
          <Button size="sm" variant="ghost" disabled={busy && ready} onClick={onBack ?? onClose}>
            {onBack ? gt`Back` : gt`Cancel`}
          </Button>
          <Button type="submit" form={id} size="sm" disabled={busy || !canManage}>
            {busy ? <Spinner aria-hidden /> : null}
            {ready
              ? editing
                ? gt`Save`
                : gt({ context: "verb, adds a provider" })`Add`
              : found === null || terminal !== null
                ? gt`Check again`
                : gt({ context: "verb, installs a program" })`Install`}
          </Button>
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
