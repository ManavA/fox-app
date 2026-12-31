import {
  CHAT_ORGANIZATIONS,
  CHAT_SORTS,
  type ChatOrganization,
  type ChatSort,
  chatViewSwitches,
} from "@t3tools/client-runtime/state/chat-view";
import { type Msg, useGT, useMessages } from "gt-react";

import { ORGANIZATION_LABELS, SORT_LABELS, SWITCH_LABELS } from "../sidebar/chatViewLabels";
import { useChatView, useTabsLayout } from "../sidebar/useChatView";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function Choice<K extends string>(props: {
  readonly label: string;
  readonly value: K;
  readonly values: readonly K[];
  readonly labels: Readonly<Record<K, string | Msg>>;
  readonly onChange: (value: K) => void;
}) {
  const m = useMessages();
  return (
    <Select value={props.value} onValueChange={(value) => props.onChange(value as K)}>
      <SelectTrigger size="sm" className="w-full sm:w-auto sm:min-w-44!" aria-label={props.label}>
        <SelectValue>{m(props.labels[props.value])}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {props.values.map((value) => (
          <SelectItem hideIndicator key={value} value={value}>
            {m(props.labels[value])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** The choices of the View menu above the side list. */
export function ChatViewSettingsRows() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const view = useChatView(useTabsLayout());
  return (
    <>
      <SettingsRow
        {...setting("chat-organization")}
        devicePreference
        resetAction={
          view.changed ? (
            <SettingResetButton
              ariaLabel={gt`Reset chat list view to default`}
              onClick={view.reset}
            />
          ) : null
        }
        control={
          <Choice<ChatOrganization>
            label={gt`Organize chats by`}
            value={view.organization}
            values={CHAT_ORGANIZATIONS}
            labels={ORGANIZATION_LABELS}
            onChange={view.organize}
          />
        }
      />
      <SettingsRow
        {...setting("chat-sort")}
        devicePreference
        control={
          <Choice<ChatSort>
            label={gt`Sort chats by`}
            value={view.sort}
            values={CHAT_SORTS[view.organization]}
            labels={SORT_LABELS}
            onChange={view.sortBy}
          />
        }
      />
      <SettingsRow {...setting("chat-list-shows")} devicePreference>
        <div className="flex flex-col gap-2 pt-2 pb-3">
          {chatViewSwitches(view.organization).map((key) => (
            <label key={key} className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={view.settings[key]}
                onCheckedChange={(on) => view.toggle(key, on)}
              />
              {m(SWITCH_LABELS[key])}
            </label>
          ))}
        </div>
      </SettingsRow>
    </>
  );
}
