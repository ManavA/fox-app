import { pairingFailureText, pairingRelayTexts } from "@t3tools/client-runtime/state/pairing";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type PairingRelay,
  PairingError,
  type PairingRelayInput,
} from "@t3tools/contracts/pairing";
import * as DateTime from "effect/DateTime";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { pairingEnvironment } from "~/state/pairing";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { AdvancedSettings } from "./AdvancedSettings";
import { SettingsRow } from "./settingsLayout";

const isPairingError = Schema.is(PairingError);

/** With one computer only a phone can use it, and only where a page for phones is set up. */
export const usesRelay = (computers: number, { on, browserPage }: PairingRelay) =>
  computers > 0 || on || browserPage === true;

export function PairingRelaySettings({
  environmentId,
  relay,
  phonesOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly relay: PairingRelay;
  readonly phonesOnly: boolean;
}) {
  const m = useMessages();
  const setRelay = useAtomCommand(pairingEnvironment.setRelay, { reportFailure: false });
  const [problem, setProblem] = useState<string | null>(null);
  const change = async (input: PairingRelayInput) => {
    setProblem(null);
    const done = await setRelay({ environmentId, input });
    if (done._tag !== "Failure" || isAtomCommandInterrupted(done)) return;
    const failure = squashAtomCommandFailure(done);
    setProblem(pairingFailureText(isPairingError(failure) ? failure : { reason: "storage" }, m));
  };
  return (
    <PairingRelayRows
      relay={relay}
      phonesOnly={phonesOnly}
      problem={problem}
      onChange={(input) => void change(input)}
    />
  );
}

export function PairingRelayRows({
  relay,
  phonesOnly = false,
  problem,
  onChange,
}: {
  readonly relay: PairingRelay;
  /** No other computer is paired. */
  readonly phonesOnly?: boolean;
  readonly problem: string | null;
  readonly onChange: (input: PairingRelayInput) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { on, address, state, until } = relay;
  const text =
    until !== null && state === "paused"
      ? gt`The service is paused until ${{
          time: formatUpcomingTimestamp(
            DateTime.formatIso(until),
            timestampFormat,
            undefined,
            undefined,
            m,
          ),
        }}.`
      : phonesOnly && on && state === "off"
        ? gt`Ready. Fox connects to the relay when you open a chat on another device.`
        : phonesOnly && state === "alone"
          ? gt`Connected. No phone or browser is using it now.`
          : phonesOnly && state === "ended"
            ? gt`The device was removed. Open a chat on it again to pair it.`
            : pairingRelayTexts[state] === null
              ? null
              : m(pairingRelayTexts[state]);
  const wantsWord = state === "word_needed" || state === "word_refused";
  return (
    <>
      <SettingsRow
        title={gt`Reach my computers from anywhere`}
        description={gt`On other networks, the connection goes through a relay. It sees which computers connect, when, from which IP address and how much they send, but not what they send.`}
        status={
          problem !== null ? (
            <span role="alert">{problem}</span>
          ) : text === null ? undefined : (
            <span role="status">{text}</span>
          )
        }
        control={
          <Switch
            checked={on}
            aria-label={gt`Reach my computers from anywhere`}
            onCheckedChange={(next) => onChange({ on: next })}
          />
        }
      />
      {wantsWord || (phonesOnly && on && !relay.hasWord) ? (
        <SavedText
          title={gt`Invite word`}
          description={
            wantsWord
              ? undefined
              : gt`Only for a relay that is by invitation. You can add it later.`
          }
          secret
          saved=""
          onSave={(word) => onChange({ word: Redacted.make(word) })}
        />
      ) : null}
      {on ? (
        <AdvancedSettings targetIds={[]}>
          <SavedText
            key={address}
            title={gt`Relay address`}
            description={gt`Both computers need the same one. A new address forgets the invite word.`}
            saved={address}
            onSave={(next) => onChange({ address: next })}
          />
        </AdvancedSettings>
      ) : null}
    </>
  );
}

function SavedText({
  title,
  description,
  secret = false,
  saved,
  onSave,
}: {
  readonly title: string;
  readonly description?: string | undefined;
  readonly secret?: boolean;
  readonly saved: string;
  readonly onSave: (text: string) => void;
}) {
  const [text, setText] = useState(saved);
  const wanted = text.trim();
  return (
    <SettingsRow
      title={title}
      description={description}
      control={
        <form
          className="flex w-full items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (wanted !== "" && wanted !== saved) onSave(wanted);
          }}
        >
          <Input
            type={secret ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            aria-label={title}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button
            type="submit"
            size="xs"
            variant="outline"
            disabled={wanted === "" || wanted === saved}
          >
            <T>Save</T>
          </Button>
        </form>
      }
    />
  );
}
