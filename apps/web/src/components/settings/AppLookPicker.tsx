import { AppLook } from "@t3tools/contracts/settings";
import { msg, useGT, useMessages } from "gt-react";
import { useId } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";

const APP_LOOK_LABELS = {
  standard: msg("Standard"),
  monospace: msg("Monospace"),
  terminal: msg("Terminal"),
} satisfies Record<AppLook, string>;

export function AppLookPicker({ id }: { id?: string }) {
  const gt = useGT();
  const m = useMessages();
  const groupName = useId();
  const look = useClientSettings((settings) => settings.look);
  return (
    <fieldset id={id} role="radiogroup" aria-label={gt`Look`} className="min-w-0">
      <legend className="mb-2 font-medium">{gt`Look`}</legend>
      <div className="grid grid-cols-3 gap-2">
        {AppLook.literals.map((value) => (
          <label key={value} className="min-w-0 cursor-pointer">
            <input
              type="radio"
              className="peer sr-only"
              name={groupName}
              value={value}
              checked={look === value}
              onChange={() => void updateClientSettings({ look: value })}
            />
            <span className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-2 text-center text-xs peer-checked:border-primary peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:-outline-offset-2 peer-focus-visible:outline-ring">
              <span
                aria-hidden="true"
                className="app-look-preview py-1"
                data-look-preview={value}
                dir="ltr"
              />
              <span className="break-words">{m(APP_LOOK_LABELS[value])}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
