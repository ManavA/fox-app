import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PhoneAlertOptions,
  PhoneAlertPhone,
  PhoneAlertStatus,
} from "@t3tools/contracts/phoneAlerts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  isTouchDevice,
  phoneAlertTexts,
  type PhonePushState,
  readPhonePushState,
  savePhoneId,
  subscribePhone,
  unsubscribePhone,
} from "../../lib/phonePush";
import { phoneAlertsEnvironment } from "../../state/phoneAlerts";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { PhoneSetupDialog } from "./PhoneSetupDialog";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";

const DEFAULT_QUIET_HOURS = { start: "22:00", end: "07:00" };

const CHAT_LABELS = {
  all: msg("All chats"),
  pinned: msg("Pinned chats"),
} satisfies Record<PhoneAlertOptions["chats"], string>;

/** Alerts that reach a phone through its browser, set up from the computer or on the phone. */
export function PhoneAlertsSettings() {
  const { environment } = useSettingsScope();
  const environmentId =
    environment?.connection.phase === "connected" && environment.serverConfig !== null
      ? environment.environmentId
      : null;
  return environmentId === null ? null : (
    <PhoneAlerts key={environmentId} environmentId={environmentId} />
  );
}

function PhoneAlerts({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const status = useEnvironmentQuery(phoneAlertsEnvironment.status({ environmentId, input: {} }));
  const servesThisPage = useAtomValue(primaryEnvironmentIdAtom) === environmentId;
  const [settingUp, setSettingUp] = useState(false);
  // An older server has no phone alerts.
  if (status.data === null) return null;
  const { phones } = status.data;
  const onPhone = servesThisPage && isTouchDevice();
  return (
    <>
      <SettingsRow
        {...searchableSetting("phone-alerts")}
        description={gt`A message on your phone when an agent finishes, fails or needs you, also with Fox closed on the phone. There is no app to install. The computer must be on.`}
        control={
          onPhone ? (
            <TurnOnHere
              environmentId={environmentId}
              status={status.data}
              onChanged={status.refresh}
            />
          ) : (
            <Button size="sm" variant="outline" onClick={() => setSettingUp(true)}>
              {phones.length === 0 ? gt`Set up` : gt`Add a phone`}
            </Button>
          )
        }
      >
        {phones.length === 0 ? null : (
          <ul className="mt-3 flex flex-col gap-2">
            {phones.map((phone) => (
              <PhoneRow
                key={phone.id}
                environmentId={environmentId}
                phone={phone}
                onChanged={status.refresh}
              />
            ))}
          </ul>
        )}
      </SettingsRow>
      {phones.length === 0 ? null : (
        <PhoneOptions
          environmentId={environmentId}
          options={status.data.options}
          onChanged={status.refresh}
        />
      )}
      <PhoneSetupDialog
        environmentId={environmentId}
        phones={phones}
        open={settingUp}
        onOpenChange={setSettingUp}
      >
        {phones.map((phone) => (
          <PhoneRow
            key={phone.id}
            environmentId={environmentId}
            phone={phone}
            onChanged={status.refresh}
          />
        ))}
      </PhoneSetupDialog>
    </>
  );
}

/** Why the button cannot work in this browser yet, in the words of the person holding it. */
function usePhoneObstacle(state: PhonePushState): string | null {
  const gt = useGT();
  switch (state) {
    case "ready":
    case "desktop-app":
      return null;
    case "insecure":
      return gt`This address has no HTTPS, and browsers allow alerts only with it. On the computer, open Settings, General, Phone and press Set up.`;
    case "install-first":
      return gt`In Safari, tap Share, then Add to Home Screen. Open Fox from the Home Screen and come back to this page.`;
    case "unsupported":
      return gt`This browser cannot show alerts from a website. Use Chrome or Firefox on Android, or Safari with iOS 16.4 or later.`;
    case "blocked":
      return gt`Notifications from Fox are off on this phone. Allow them in the phone's settings for Fox or this browser, then open this page again.`;
  }
}

function TurnOnHere({
  environmentId,
  status,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: PhoneAlertStatus;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const turnOn = useAtomCommand(phoneAlertsEnvironment.turnOn, { reportFailure: false });
  const [state, setState] = useState(readPhonePushState);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const obstacle = usePhoneObstacle(state);
  if (status.phones.some((phone) => phone.current)) return null;

  const signUp = async () => {
    const subscription = await subscribePhone(status.publicKey);
    setState(readPhonePushState());
    if (subscription === null) return;
    const result = await turnOn({
      environmentId,
      input: { subscription, texts: phoneAlertTexts(m) },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    savePhoneId(result.value.id);
    onChanged();
  };
  const start = () => {
    setBusy(true);
    setProblem(null);
    void signUp()
      .catch(() =>
        setProblem(
          gt`The phone could not sign up for alerts. Check that it is online and try again.`,
        ),
      )
      .finally(() => setBusy(false));
  };
  const text = obstacle ?? problem ?? (busy ? gt`This can take up to a minute.` : null);
  return (
    <div className="flex max-w-sm flex-col items-start gap-2">
      {obstacle === null ? (
        <Button size="sm" disabled={busy} onClick={start}>
          {busy ? gt`Turning on…` : gt`Turn on for this phone`}
        </Button>
      ) : null}
      {text === null ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {text}
        </p>
      )}
    </div>
  );
}

function PhoneRow({
  environmentId,
  phone,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly phone: PhoneAlertPhone;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const test = useAtomCommand(phoneAlertsEnvironment.test, { reportFailure: false });
  const remove = useAtomCommand(phoneAlertsEnvironment.remove);
  const mayOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canRemove = mayOperate || phone.current;
  /** The confirmation that was there when the person pressed Test. */
  const [sentAfter, setSentAfter] = useState<string | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const waiting = sentAfter !== undefined && sentAfter === phone.confirmedAt && problem === null;
  const label = phone.label ?? gt`Phone`;

  const sendTest = async () => {
    setProblem(null);
    setSentAfter(phone.confirmedAt);
    const result = await test({ environmentId, input: { id: phone.id } });
    const sent = result._tag === "Success" ? result.value.result : "failed";
    if (sent === "sent") return;
    setProblem(
      sent === "gone"
        ? gt`This phone no longer accepts alerts. Turn them on again on the phone.`
        : gt`The phone's push service did not take the message. Check that this computer is online and try again.`,
    );
    onChanged();
  };
  const state =
    problem ??
    (waiting
      ? gt`Sent. Look at the phone.`
      : phone.confirmedAt === null
        ? gt`Not tested yet`
        : gt`Works. The test message arrived.`);
  const works = phone.confirmedAt !== null && problem === null && !waiting;
  return (
    <li className="flex list-none flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/60 px-3 py-2">
      <ConnectionStatusDot
        dotClassName={problem ? "bg-destructive" : works ? "bg-success" : "bg-muted-foreground/40"}
      />
      <div className="min-w-0 flex-1 basis-44">
        <p className="truncate text-sm font-medium">
          {phone.current ? gt`${{ label }} (this phone)` : label}
        </p>
        <p
          role="status"
          className={works ? "text-xs text-success" : "text-xs text-muted-foreground"}
        >
          {state}
        </p>
      </div>
      <Button size="xs" variant="outline" onClick={() => void sendTest()}>
        <T>Send a test</T>
      </Button>
      <Button
        size="xs"
        variant="ghost"
        disabled={!canRemove}
        aria-label={gt`Remove ${{ label }}`}
        onClick={async () => {
          const result = await remove({ environmentId, input: { id: phone.id } });
          if (result._tag === "Failure") return;
          if (phone.current) await unsubscribePhone().catch(() => undefined);
          onChanged();
        }}
      >
        <T>Remove</T>
      </Button>
    </li>
  );
}

function PhoneOptions({
  environmentId,
  options,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly options: PhoneAlertOptions;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const setOptions = useAtomCommand(phoneAlertsEnvironment.setOptions, { reportFailure: false });
  const change = async (next: Partial<PhoneAlertOptions>) => {
    const result = await setOptions({ environmentId, input: { ...options, ...next } });
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`The phone setting was not saved` });
    }
    onChanged();
  };
  const { quietHours } = options;
  const changeQuietHours = (hours: Partial<typeof DEFAULT_QUIET_HOURS>) =>
    change({
      quietHours: {
        ...DEFAULT_QUIET_HOURS,
        ...quietHours,
        ...hours,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
  return (
    <>
      <SettingsRow
        title={gt`Chats that alert the phone`}
        description={gt`One message for each event. The chat you have open and use stays quiet.`}
        control={
          <Select
            value={options.chats}
            disabled={!canChange}
            onValueChange={(chats) => {
              if (chats !== null) void change({ chats });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-56"
              aria-label={gt`Chats that alert the phone`}
            >
              <SelectValue>{m(CHAT_LABELS[options.chats])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value="all">
                {m(CHAT_LABELS.all)}
              </SelectItem>
              <SelectItem hideIndicator value="pinned">
                {m(CHAT_LABELS.pinned)}
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`Phone: only when a chat needs you`}
        description={gt`Approvals, questions and failures. Finished turns stay quiet.`}
        control={
          <Switch
            checked={options.onlyWhenNeeded}
            disabled={!canChange}
            onCheckedChange={(onlyWhenNeeded) => void change({ onlyWhenNeeded })}
            aria-label={gt`Phone: only when a chat needs you`}
          />
        }
      />
      <SettingsRow
        title={gt`Phone: show what the agent wrote`}
        description={gt`Puts the start of the answer or question on the lock screen, where others can read it. Off, the message has only the chat's title and state.`}
        control={
          <Switch
            checked={options.showContents}
            disabled={!canChange}
            onCheckedChange={(showContents) => void change({ showContents })}
            aria-label={gt`Phone: show what the agent wrote`}
          />
        }
      />
      <SettingsRow
        title={gt`Phone: quiet hours`}
        description={gt`Nothing is sent in these hours, and it does not follow later.`}
        control={
          <div className="flex flex-wrap items-center gap-2">
            {quietHours === null ? null : (
              <>
                <TimeInput
                  label={gt`Quiet from`}
                  value={quietHours.start}
                  disabled={!canChange}
                  onChange={(start) => void changeQuietHours({ start })}
                />
                <TimeInput
                  label={gt`Quiet until`}
                  value={quietHours.end}
                  disabled={!canChange}
                  onChange={(end) => void changeQuietHours({ end })}
                />
              </>
            )}
            <Switch
              checked={quietHours !== null}
              disabled={!canChange}
              onCheckedChange={(on) =>
                void (on ? changeQuietHours({}) : change({ quietHours: null }))
              }
              aria-label={gt`Phone: quiet hours`}
            />
          </div>
        }
      />
    </>
  );
}

function TimeInput({
  label,
  value,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Input
      nativeInput
      size="sm"
      type="time"
      className="w-28"
      aria-label={label}
      disabled={disabled}
      defaultValue={value}
      onBlur={(event) => {
        const next = event.target.value;
        if (/^\d{2}:\d{2}$/.test(next) && next !== value) onChange(next);
      }}
    />
  );
}
