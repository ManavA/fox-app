import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { useGT, plural, part } from "gt-react";
import { CheckIcon } from "lucide-react";

import { useClientSettings } from "../../../hooks/useSettings";
import { useTheme } from "../../../hooks/useTheme";
import { shortcutLabelForCommand } from "../../../keybindings";
import { formatSnapShotShortcutLabel } from "../../../lib/snapShotShortcut";
import type { SetupStep } from "../../../onboarding/setupSteps.logic";
import { primaryServerKeybindingsAtom } from "../../../state/server";
import { Button } from "../../ui/button";
import { Kbd } from "../../ui/kbd";
import { usePhoneLink } from "./PhoneStep";
import { SetupCard } from "./SetupCard";

function SummaryRow({
  name,
  done,
  detail,
  onOpen,
}: {
  readonly name: string;
  readonly done: boolean;
  readonly detail: string;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const action = done ? gt({ context: "verb, changes a choice" })`Change` : gt`Set up`;
  return (
    <li className="flex min-h-11 items-center gap-3 py-1.5">
      <span
        aria-hidden
        className={
          done
            ? "flex size-5 shrink-0 items-center justify-center rounded-full bg-success text-white"
            : "size-5 shrink-0 rounded-full border-2 border-dashed border-border"
        }
      >
        {done ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
      </span>
      <span className="min-w-0 flex-1 text-sm">
        <span className="font-medium">{name}</span>{" "}
        <span className="text-muted-foreground">{detail}</span>
      </span>
      <Button
        size="xs"
        variant={done ? "ghost-muted" : "outline"}
        aria-label={gt`${{ action }}: ${{ name }}`}
        onClick={onOpen}
      >
        {action}
      </Button>
    </li>
  );
}

function PhoneRow({
  environmentId,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { isSignedIn, shared, reachability } = usePhoneLink(environmentId);
  const done =
    isSignedIn === true && shared && (reachability === undefined || reachability === "reachable");
  return (
    <SummaryRow
      name={gt`Phone`}
      done={done}
      detail={done ? gt`Can reach this computer` : gt`Not connected`}
      onOpen={onOpen}
    />
  );
}

/** What is set up, what was skipped, and a few shortcuts from the person's own keymap. */
export function ReadyStep({
  environmentId,
  steps,
  readyCount,
  computerReady,
  projectCount,
  onStep,
}: {
  readonly environmentId: EnvironmentId;
  readonly steps: ReadonlyArray<SetupStep>;
  readonly readyCount: number;
  readonly computerReady: boolean;
  readonly projectCount: number;
  readonly onStep: (step: SetupStep) => void;
}) {
  const gt = useGT();
  const { appearanceMode } = useTheme();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const quickTerminal = useClientSettings((settings) => settings.quickTerminalShortcut);
  const shortcuts = (
    [
      ["commandPalette.toggle", gt`Find anything or run a command`],
      ["chat.new", gt`Start a new chat`],
      ["terminal.toggle", gt`Show or hide the terminal`],
      ["sidebar.toggle", gt`Show or hide the sidebar`],
    ] satisfies ReadonlyArray<readonly [KeybindingCommand, string]>
  ).flatMap(([command, label]) => {
    const keys = shortcutLabelForCommand(keybindings, command);
    return keys === null ? [] : [{ command: command as string, label, keys }];
  });
  if (quickTerminal !== null) {
    shortcuts.push({
      command: "quick-terminal",
      label: gt`Drop a terminal over any app`,
      keys: formatSnapShotShortcutLabel(quickTerminal),
    });
  }
  return (
    <>
      <SetupCard title={gt`Your setup`}>
        <ul className="divide-y divide-border/60">
          <SummaryRow
            name={gt({ context: "setup step, how the app looks" })`Look`}
            done
            detail={
              appearanceMode === "system"
                ? gt`Follows your system`
                : appearanceMode === "light"
                  ? gt`Light`
                  : gt`Dark`
            }
            onOpen={() => onStep("look")}
          />
          <SummaryRow
            name={gt`Agents`}
            done={readyCount > 0}
            detail={
              readyCount > 0
                ? gt`${plural(
                    { count: readyCount },
                    {
                      one: part`${{ count: readyCount }} agent ready`,
                      other: part`${{ count: readyCount }} agents ready`,
                    },
                  )}`
                : gt`None yet. Fox needs one to chat.`
            }
            onOpen={() => onStep("agents")}
          />
          {steps.includes("computer") ? (
            <SummaryRow
              name={gt`Your Mac`}
              done={computerReady}
              detail={
                computerReady ? gt`Agents can use your apps` : gt`Agents cannot use your apps`
              }
              onOpen={() => onStep("computer")}
            />
          ) : null}
          <SummaryRow
            name={gt`Your work`}
            done={projectCount > 0}
            detail={
              projectCount > 0
                ? gt`${plural(
                    { count: projectCount },
                    {
                      one: part`${{ count: projectCount }} project`,
                      other: part`${{ count: projectCount }} projects`,
                    },
                  )}`
                : gt`No projects yet`
            }
            onOpen={() => onStep("work")}
          />
          {steps.includes("phone") ? (
            <PhoneRow environmentId={environmentId} onOpen={() => onStep("phone")} />
          ) : null}
        </ul>
      </SetupCard>
      {shortcuts.length === 0 ? null : (
        <SetupCard title={gt`Good to know`}>
          <ul>
            {shortcuts.map(({ command, label, keys }) => (
              <li key={command} className="flex min-h-9 items-center justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{label}</span>
                <Kbd variant="outline">{keys}</Kbd>
              </li>
            ))}
          </ul>
        </SetupCard>
      )}
    </>
  );
}
