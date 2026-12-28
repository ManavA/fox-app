import { useAtomValue } from "@effect/atom-react";
import {
  initialVendorModels,
  isPickedModels,
  MODEL_VENDOR_ROW_LIMIT,
  modelVendorProblem,
  openCodePlanLabel,
  openCodeRegionHelp,
  searchVendorModels,
  toggleVendorModel,
  vendorModelDetail,
  withPickedFirst,
} from "@t3tools/client-runtime/model-vendors";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type CheckModelVendorInput,
  type CheckModelVendorResult,
  MODEL_VENDORS,
  ModelVendorError,
  type ModelVendorId,
  OPENCODE_FLASH,
  type OpenCodePlan,
  type SaveModelVendorInput,
  type SaveModelVendorResult,
} from "@t3tools/contracts/modelVendor";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";
import { OpenRouterSignIn } from "./OpenRouterSignIn";

const isModelVendorError = Schema.is(ModelVendorError);
type KeySource = Pick<CheckModelVendorInput, "key" | "signIn">;

interface ModelVendorDialogProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly vendor: ModelVendorId;
  /** Set to change an added provider, whose key is kept unless another is given. */
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly savedModels?: ReadonlyArray<string> | undefined;
  readonly savedPlan?: OpenCodePlan | undefined;
  readonly onClose: () => void;
  /** Returns to the list this vendor was picked from. */
  readonly onBack?: (() => void) | undefined;
  readonly onSaved?: ((instanceId: ProviderInstanceId) => void) | undefined;
}

/** Adds OpenRouter or DeepSeek, or changes an added one: a key first, then its models. */
export function ModelVendorDialog(props: ModelVendorDialogProps) {
  const { environmentId } = props;
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const claudeInstalled = useAtomValue(providersIgnoringCheckedAtAtom(environmentId)).some(
    (provider) => provider.driver === "claudeAgent" && provider.installed,
  );
  const options = { reportFailure: false, reportDefect: false };
  const checkVendor = useAtomCommand(serverEnvironment.checkModelVendor, options);
  const saveVendor = useAtomCommand(serverEnvironment.saveModelVendor, options);
  return (
    <ModelVendorSteps
      {...props}
      canManage={canManage}
      prepared={prepared}
      claudeInstalled={claudeInstalled}
      check={(input) => checkVendor({ environmentId, input })}
      save={(input) => saveVendor({ environmentId, input })}
    />
  );
}

export function ModelVendorSteps({
  environmentLabel,
  vendor,
  instanceId,
  savedModels = [],
  savedPlan,
  onClose,
  onBack,
  onSaved,
  canManage,
  prepared,
  claudeInstalled,
  check: checkVendor,
  save: saveVendor,
}: Omit<ModelVendorDialogProps, "environmentId"> & {
  readonly canManage: boolean;
  /** What a sign-in goes through; without one, only a key can be pasted. */
  readonly prepared: PreparedConnection | null;
  readonly claudeInstalled: boolean;
  readonly check: (
    input: CheckModelVendorInput,
  ) => Promise<AtomCommandResult<CheckModelVendorResult, unknown>>;
  readonly save: (
    input: SaveModelVendorInput,
  ) => Promise<AtomCommandResult<SaveModelVendorResult, unknown>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const id = useId();
  const { keysUrl, creditUrl } = MODEL_VENDORS[vendor];
  const label = vendor === "opencode" ? gt`OpenCode models` : MODEL_VENDORS[vendor].label;
  const editing = instanceId !== undefined;

  const [key, setKey] = useState("");
  const [source, setSource] = useState<KeySource>({});
  const [checked, setChecked] = useState<CheckModelVendorResult | null>(null);
  const [step, setStep] = useState(0);
  const [plan, setPlan] = useState<OpenCodePlan | undefined>();
  const [picked, setPicked] = useState<ReadonlyArray<string>>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);

  const problemOf = (cause: unknown) =>
    modelVendorProblem(vendor, isModelVendorError(cause) ? cause.reason : "unreachable", m);

  const check = async (next: KeySource) => {
    setChecked(null);
    setBusy(true);
    setProblem(null);
    const result = await checkVendor({ vendor, ...(editing ? { instanceId } : {}), ...next });
    setBusy(false);
    if (result._tag === "Failure") {
      setProblem(problemOf(squashAtomCommandFailure(result)));
      return;
    }
    const { status, models, plan: checkedPlan } = result.value;
    if (status !== "ok" && (vendor === "opencode" || status !== "noCredit")) {
      setProblem(modelVendorProblem(vendor, status, m));
      keyRef.current?.focus();
      return;
    }
    const savedPlanUnavailable = savedPlan !== undefined && checkedPlan !== savedPlan;
    setSource(next);
    setChecked(result.value);
    setPlan(savedPlanUnavailable ? undefined : checkedPlan);
    setPicked((current) =>
      savedPlanUnavailable
        ? []
        : initialVendorModels(models, current.length > 0 ? current : savedModels, checkedPlan),
    );
    setStep(1);
  };

  const needsPlan = vendor === "opencode" && plan === undefined;
  const save = async () => {
    if (needsPlan || !isPickedModels(picked)) return;
    setBusy(true);
    setProblem(null);
    const result = await saveVendor({
      vendor,
      ...(editing ? { instanceId } : {}),
      ...source,
      ...(plan === undefined ? {} : { plan }),
      ...(plan !== undefined && savedPlan !== undefined && plan !== savedPlan
        ? { confirmPlanChange: true }
        : {}),
      models: picked,
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setProblem(problemOf(squashAtomCommandFailure(result)));
      return;
    }
    toastManager.add({
      type: "success",
      title: editing
        ? gt`${{ provider: label }} saved`
        : gt`${{ provider: label }} added. Pick one of its models in a new chat.`,
    });
    onSaved?.(result.value.instanceId);
    onClose();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !canManage) return;
    if (step === 1) void save();
    else if (key.trim() !== "") void check({ key: key.trim() });
    else if (editing) void check({});
    else {
      setProblem(modelVendorProblem(vendor, "noKey", m));
      keyRef.current?.focus();
    }
  };

  const plans = checked?.plans ?? [];
  const models =
    vendor !== "opencode"
      ? withPickedFirst(checked?.models ?? [], savedModels)
      : (plans.find((option) => option.plan === plan)?.models ?? []);
  const selectPlan = (next: OpenCodePlan) => {
    if (next === plan) return;
    setPlan(next);
    setProblem(null);
    setQuery("");
    setPicked(
      initialVendorModels(plans.find((option) => option.plan === next)?.models ?? [], [], next),
    );
  };
  const found = searchVendorModels(models, query);
  const shown = found.slice(0, MODEL_VENDOR_ROW_LIMIT);
  const first = models.find((model) => model.slug === picked[0]);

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
            editing ? gt`${{ provider: label }} key and models` : gt`Add ${{ provider: label }}`
          }
          description={
            vendor === "opencode" ? (
              <T>
                Use an OpenCode API key with Claude Code. The OpenCode agent is a separate install.
              </T>
            ) : (
              <T>
                <Var>{label}</Var> models run in Claude Code on <Var>{environmentLabel}</Var>, apart
                from your Claude account.
              </T>
            )
          }
        >
          <WizardSteps
            steps={[
              gt({ context: "wizard step, an API key" })`Key`,
              gt({ context: "wizard step" })`Models`,
            ]}
            currentStep={step}
            isStepDisabled={(index) => busy || (index === 1 && checked === null)}
            onStepChange={(next) => {
              setProblem(null);
              setStep(next);
            }}
          />
        </WizardHeader>
        <WizardPanel>
          <form id={id} noValidate className="grid gap-4" onSubmit={submit}>
            {step === 0 ? (
              <>
                {claudeInstalled ? null : (
                  <Alert variant="info" role="note">
                    <AlertDescription>
                      {gt`Claude Code isn't installed on ${{ environment: environmentLabel }} yet. You can add ${{ provider: label }} now and install Claude Code afterwards.`}
                    </AlertDescription>
                  </Alert>
                )}
                {vendor === "openrouter" && prepared !== null ? (
                  <OpenRouterSignIn
                    prepared={prepared}
                    purpose="provider"
                    disabled={busy || !canManage}
                    onSignedIn={(state) => void check({ signIn: state })}
                  />
                ) : null}
                <div className="grid gap-2">
                  <Label htmlFor={`${id}-key`}>
                    {vendor === "opencode"
                      ? gt`OpenCode API key`
                      : gt`${{ provider: label }} API key`}
                  </Label>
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
                    placeholder={editing ? gt`Leave empty to keep the saved key` : undefined}
                    onChange={(event) => {
                      setChecked(null);
                      setProblem(null);
                      setKey(event.target.value);
                    }}
                  />
                  <p id={`${id}-help`} className="text-xs text-muted-foreground">
                    <T>
                      The key is kept on <Var>{environmentLabel}</Var> and sent only to{" "}
                      <Var>{label}</Var>.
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
              </>
            ) : (
              <>
                {plans.length > 1 || (plans.length > 0 && needsPlan) ? (
                  <fieldset disabled={busy} className="grid gap-2">
                    <legend className="mb-2 text-sm font-medium">
                      <T>Billing plan</T>
                    </legend>
                    {needsPlan && savedPlan !== undefined ? (
                      <p className="text-sm text-muted-foreground">
                        <T>
                          Choose a new billing plan to use this key. Your saved key stays in use
                          until you save.
                        </T>
                      </p>
                    ) : null}
                    {plans.map(({ plan: option }) => (
                      <label key={option} className="flex items-center gap-2 text-sm">
                        <input
                          type="radio"
                          name={`${id}-plan`}
                          checked={plan === option}
                          onChange={() => selectPlan(option)}
                          className="accent-primary"
                        />
                        {openCodePlanLabel(option, m)}
                      </label>
                    ))}
                  </fieldset>
                ) : plan === undefined ? null : (
                  <p className="text-sm font-medium">{openCodePlanLabel(plan, m)}</p>
                )}
                {plan === "go" ? (
                  <p className="text-xs text-muted-foreground">
                    <T>
                      If Use balance is on in OpenCode Console, requests after your Go limit use
                      workspace credit.
                    </T>
                  </p>
                ) : null}
                {plan === "go" &&
                [OPENCODE_FLASH, "deepseek-v4-pro"].some(
                  (slug) => !models.some((model) => model.slug === slug),
                ) ? (
                  <Alert variant="info" role="status">
                    <AlertDescription>{openCodeRegionHelp(m)}</AlertDescription>
                  </Alert>
                ) : null}
                {checked?.status === "noCredit" ? (
                  <Alert variant="warning" role="status">
                    <AlertDescription>
                      <p>
                        {vendor === "openrouter"
                          ? gt`The key works, but this ${{ provider: label }} account has no credit. Only free models will answer until you add some.`
                          : gt`The key works, but this ${{ provider: label }} account has no credit. Chats won't get an answer until you add some.`}{" "}
                        <a
                          href={creditUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-foreground underline underline-offset-2"
                        >
                          <T>Add credit</T>
                        </a>
                      </p>
                    </AlertDescription>
                  </Alert>
                ) : null}
                {needsPlan ? null : (
                  <>
                    <p className="text-sm text-muted-foreground">
                      {first
                        ? gt`New chats start with ${{ model: first.name }}. You can switch in the chat.`
                        : gt`Pick the models you want in the model picker. The first one you pick starts new chats.`}
                    </p>
                    {models.length > 8 ? (
                      <Input
                        type="search"
                        aria-label={gt`Search models`}
                        placeholder={gt`Search ${{ count: models.length }} models`}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.preventDefault();
                        }}
                      />
                    ) : null}
                    <ul className="grid gap-0.5" aria-label={gt`Models`}>
                      {shown.map((model) => (
                        <li key={model.slug}>
                          <label className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-2 hover:bg-muted">
                            <Checkbox
                              className="mt-0.5"
                              checked={picked.includes(model.slug)}
                              disabled={busy}
                              onCheckedChange={() =>
                                setPicked((current) => toggleVendorModel(current, model.slug))
                              }
                            />
                            <span className="min-w-0 flex-1">
                              <span dir="auto" className="block text-sm text-foreground">
                                {model.name}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {vendorModelDetail(model, locale, m, plan)}
                              </span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    {found.length === 0 ? (
                      <p className="text-sm text-muted-foreground" role="status">
                        {models.length === 0 && plan !== undefined ? (
                          <T>No models are available on this plan.</T>
                        ) : (
                          <T>No models match your search.</T>
                        )}
                      </p>
                    ) : found.length > shown.length ? (
                      <p className="text-xs text-muted-foreground">
                        <T>Search to see more models.</T>
                      </p>
                    ) : null}
                  </>
                )}
              </>
            )}
            {problem ? (
              <p className="text-sm text-destructive" role="alert">
                {problem}
              </p>
            ) : null}
          </form>
        </WizardPanel>
        <WizardFooter>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (step === 1) {
                setProblem(null);
                setStep(0);
              } else (onBack ?? onClose)();
            }}
          >
            {step === 1 || onBack ? gt`Back` : gt`Cancel`}
          </Button>
          <Button
            type="submit"
            form={id}
            size="sm"
            disabled={busy || !canManage || (step === 1 && (needsPlan || picked.length === 0))}
          >
            {busy ? <Spinner aria-hidden /> : null}
            {step === 0 ? gt`Next` : editing ? gt`Save` : gt`Add ${{ provider: label }}`}
          </Button>
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
