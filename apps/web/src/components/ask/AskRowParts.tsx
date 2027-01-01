import type { AskKind } from "@t3tools/client-runtime/ask";
import { msg, type Msg, useGT, useMessages } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ASK_SETTING_CONTROLS, askSettingPatch, readAskSetting } from "./askSettingControls";

const SOURCES: Readonly<Record<AskKind, string | Msg>> = {
  action: msg("Action"),
  setting: msg("Setting"),
  chat: msg("Chat"),
  file: msg("File"),
  code: msg("Code"),
  note: msg("Note"),
  terminal: msg("Terminal"),
  page: msg("Page"),
  help: msg("Help"),
  skill: msg("Skill"),
  project: msg("Project"),
  task: msg("Task"),
};

/** The end of a row: its own marks, a control when it is a setting, and where it comes from. */
export function AskRowEnd({ kind, children }: { kind: AskKind; children?: ReactNode }) {
  const messages = useMessages();
  return (
    <span className="ms-auto flex shrink-0 items-center gap-2">
      {children}
      <span className="min-w-14 text-end text-xs text-muted-foreground">
        {messages(SOURCES[kind])}
      </span>
    </span>
  );
}

/** Changes a setting in its row. The row's own click is Enter, so the control keeps its clicks. */
export function AskSettingField({ id, title }: { id: string; title: string }) {
  const messages = useMessages();
  const gt = useGT();
  const control = ASK_SETTING_CONTROLS[id]!;
  const settings = useClientSettings();
  const state = readAskSetting(id, control, settings, "");
  const set = (value: boolean | number | string) =>
    void updateClientSettings(askSettingPatch(control, value));
  return (
    <span className="flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
      {state.kind === "switch" ? (
        <Switch
          size="sm"
          tabIndex={-1}
          aria-label={title}
          checked={state.on}
          onCheckedChange={set}
        />
      ) : state.kind === "size" && control.kind === "size" ? (
        <>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            tabIndex={-1}
            aria-label={gt`Smaller`}
            disabled={state.value <= control.least}
            onClick={() => set(state.value - 1)}
          >
            <MinusIcon />
          </Button>
          <span className="min-w-8 text-center text-xs tabular-nums">
            {gt`${{ size: state.value }} px`}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            tabIndex={-1}
            aria-label={gt`Larger`}
            disabled={state.value >= control.most}
            onClick={() => set(state.value + 1)}
          >
            <PlusIcon />
          </Button>
        </>
      ) : control.kind === "choice" && state.kind === "choice" ? (
        <>
          <span className="text-xs sm:hidden">
            {messages(control.choices.find(({ value }) => value === state.value)?.label ?? "")}
          </span>
          <ToggleGroup
            variant="default"
            className="max-sm:hidden"
            aria-label={title}
            value={state.value === null ? [] : [state.value]}
            onValueChange={([value]) => {
              if (typeof value === "string") set(value);
            }}
          >
            {control.choices.map(({ value, label }) => (
              <Toggle key={value} value={value} tabIndex={-1}>
                {messages(label)}
              </Toggle>
            ))}
          </ToggleGroup>
        </>
      ) : null}
    </span>
  );
}
