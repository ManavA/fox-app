import {
  DEFAULT_GOAL_LIMITS,
  type GoalCheck,
  type GoalLimits,
  type GoalProposal,
} from "@t3tools/contracts/goal";
import { goalCheckName } from "@t3tools/client-runtime/state/goals";
import { T, useGT, useLocale } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { WorkWindow } from "../ui/WorkWindow";

export interface GoalSettings {
  readonly checks: ReadonlyArray<GoalCheck>;
  readonly limits: GoalLimits;
  readonly otherAgent: boolean;
}
interface CheckRow {
  readonly id: number;
  readonly check: GoalCheck;
  readonly on: boolean;
}
const MAX_CHECKS = 12;
const emptyCheck = (type: GoalCheck["type"]): GoalCheck =>
  type === "command" ? { type, command: "" } : { type, url: "http://localhost:", text: "" };
const isComplete = (check: GoalCheck) =>
  check.type === "command"
    ? check.command.trim() !== ""
    : /^https?:\/\/\S+$/iu.test(check.url.trim()) && check.text.trim() !== "";

/** The text of a limit. Empty means no limit; anything else has to be a whole number above zero. */
const readLimit = (value: string, separator: string) => {
  const digits = value.replaceAll(separator, "").trim();
  return digits === "" ? undefined : /^[1-9]\d*$/u.test(digits) ? Number(digits) : null;
};

export function GoalPanel({
  text,
  onTextChange,
  proposal,
  initial,
  busy = false,
  error = null,
  onClose,
  onSubmit,
}: {
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  /** The checks found in the project; `null` while Fox looks. */
  readonly proposal: {
    readonly checks: GoalProposal["checks"] | null;
    readonly error: string | null;
    readonly retry: () => void;
  };
  /** Set while an existing goal is edited. */
  readonly initial?: GoalSettings | undefined;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onClose: () => void;
  readonly onSubmit: (settings: GoalSettings) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const separator =
    new Intl.NumberFormat(locale).formatToParts(1_234_567).find(({ type }) => type === "group")
      ?.value ?? ",";
  const grouped = (value: number | null | undefined) => value?.toLocaleString(locale) ?? "";
  const id = useId();
  const [edited, setRows] = useState<ReadonlyArray<CheckRow> | null>(
    () => initial?.checks.map((check, index) => ({ id: index, check, on: true })) ?? null,
  );
  const rows =
    edited ??
    proposal.checks?.map(({ check, kind }, index) => ({ id: index, check, on: kind !== "lint" })) ??
    [];
  const limits = initial?.limits ?? DEFAULT_GOAL_LIMITS;
  const [minutes, setMinutes] = useState(() => grouped(limits.minutes));
  const [turns, setTurns] = useState(() => grouped(limits.turns));
  const [tokens, setTokens] = useState(() => grouped(limits.tokens));
  const [otherAgent, setOtherAgent] = useState(initial?.otherAgent ?? false);
  const looking = initial === undefined && proposal.checks === null && proposal.error === null;
  const read = {
    minutes: readLimit(minutes, separator),
    turns: readLimit(turns, separator),
    tokens: readLimit(tokens, separator),
  };
  const chosen = rows.filter(({ on }) => on);
  const canSubmit =
    !busy &&
    !looking &&
    text.trim() !== "" &&
    chosen.every(({ check }) => isComplete(check)) &&
    Object.values(read).every((limit) => limit !== null);
  const submit = () => {
    if (!canSubmit) return;
    onSubmit({
      checks: [
        ...new Map(
          chosen.map(({ check }) => {
            const trimmed: GoalCheck =
              check.type === "command"
                ? { type: "command", command: check.command.trim() }
                : { type: "page", url: check.url.trim(), text: check.text.trim() };
            return [goalCheckName(trimmed), trimmed] as const;
          }),
        ).values(),
      ],
      limits: {
        ...(read.minutes == null ? {} : { minutes: read.minutes }),
        ...(read.turns == null ? {} : { turns: read.turns }),
        ...(read.tokens == null ? {} : { tokens: read.tokens }),
      },
      otherAgent,
    });
  };
  const change = (rowId: number, fields: Partial<CheckRow>) =>
    setRows(rows.map((row) => (row.id === rowId ? { ...row, ...fields } : row)));
  const add = (type: GoalCheck["type"]) =>
    setRows([
      ...rows,
      { id: Math.max(-1, ...rows.map((row) => row.id)) + 1, check: emptyCheck(type), on: true },
    ]);
  const limitFields = [
    [gt`Minutes`, minutes, setMinutes, read.minutes],
    [gt({ context: "turns of the agent, a limit" })`Turns`, turns, setTurns, read.turns],
    [gt({ context: "language model tokens, a limit" })`Tokens`, tokens, setTokens, read.tokens],
  ] as const;

  return (
    <Dialog
      modal={false}
      disablePointerDismissal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <WorkWindow windowId="goal" initialWidth={520} initialHeight={640} showCloseButton>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {initial === undefined ? <T>Until it is done</T> : <T>Edit goal</T>}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-6">
              <div className="space-y-2">
                <label htmlFor={`${id}-text`} className="text-sm font-medium">
                  <T context="what the agent has to reach">Goal</T>
                </label>
                <Textarea
                  id={`${id}-text`}
                  autoFocus
                  rows={3}
                  dir="auto"
                  value={text}
                  onChange={(event) => onTextChange(event.currentTarget.value)}
                />
              </div>
              <fieldset className="space-y-2">
                <legend className="mb-2 text-sm font-medium">
                  <T>Checks</T>
                </legend>
                {looking ? (
                  <p
                    role="status"
                    className="flex items-center gap-2 text-sm text-muted-foreground"
                  >
                    <Spinner className="size-4" />
                    <T>Looking for checks</T>
                  </p>
                ) : null}
                {proposal.error !== null && initial === undefined ? (
                  <p role="alert" className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 wrap-anywhere text-destructive-foreground">
                      {proposal.error}
                    </span>
                    <Button type="button" size="xs" variant="outline" onClick={proposal.retry}>
                      <T>Try again</T>
                    </Button>
                  </p>
                ) : null}
                {rows.map(({ id: rowId, check, on }, index) => (
                  <div key={rowId} className="flex items-start gap-2">
                    <Checkbox
                      className="mt-2"
                      aria-label={gt`Use check ${{ number: index + 1 }}`}
                      checked={on}
                      onCheckedChange={(checked) => change(rowId, { on: checked })}
                    />
                    {check.type === "command" ? (
                      <Textarea
                        rows={1}
                        aria-label={gt`Command of check ${{ number: index + 1 }}`}
                        className="min-w-0 flex-1"
                        dir="ltr"
                        spellCheck={false}
                        autoCapitalize="off"
                        value={check.command}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.preventDefault();
                        }}
                        onChange={(event) =>
                          change(rowId, {
                            check: {
                              ...check,
                              command: event.currentTarget.value.replace(/\s*\n\s*/gu, " "),
                            },
                          })
                        }
                      />
                    ) : (
                      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row">
                        <Input
                          type="url"
                          aria-label={gt`Page address of check ${{ number: index + 1 }}`}
                          className="min-w-0 flex-1"
                          dir="ltr"
                          value={check.url}
                          onChange={(event) =>
                            change(rowId, { check: { ...check, url: event.currentTarget.value } })
                          }
                        />
                        <Input
                          aria-label={gt`Text that page must show, check ${{ number: index + 1 }}`}
                          className="min-w-0 flex-1"
                          dir="auto"
                          placeholder={gt`Text on the page`}
                          value={check.text}
                          onChange={(event) =>
                            change(rowId, { check: { ...check, text: event.currentTarget.value } })
                          }
                        />
                      </div>
                    )}
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={gt`Remove check ${{ number: index + 1 }}`}
                      onClick={() => setRows(rows.filter((row) => row.id !== rowId))}
                    >
                      <XIcon />
                    </Button>
                  </div>
                ))}
                {looking ? null : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={rows.length >= MAX_CHECKS}
                      onClick={() => add("command")}
                    >
                      <PlusIcon />
                      <T context="a command to run as a check">Command</T>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={rows.length >= MAX_CHECKS}
                      onClick={() => add("page")}
                    >
                      <PlusIcon />
                      <T context="a web page to look at as a check">Page</T>
                    </Button>
                    {chosen.length === 0 ? (
                      <span className="text-sm text-muted-foreground">
                        <T>Another agent decides</T>
                      </span>
                    ) : null}
                  </div>
                )}
              </fieldset>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">
                  <T context="limits for time, turns and tokens">Limits</T>
                </legend>
                <div className="grid grid-cols-[2fr_2fr_3fr] gap-2">
                  {limitFields.map(([label, value, set, limit]) => (
                    <label key={label} className="space-y-1 text-xs text-muted-foreground">
                      {label}
                      <Input
                        inputMode="numeric"
                        dir="ltr"
                        placeholder={gt({ context: "no limit" })`None`}
                        aria-invalid={limit === null || undefined}
                        value={value}
                        onChange={(event) => set(event.currentTarget.value)}
                        onBlur={() => {
                          if (limit) set(grouped(limit));
                        }}
                      />
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={otherAgent} onCheckedChange={setOtherAgent} />
                <T>Another agent may take over</T>
              </label>
              {error === null ? null : (
                <p role="alert" className="text-sm wrap-anywhere text-destructive-foreground">
                  {error}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="submit" size="sm" disabled={!canSubmit}>
              {initial === undefined ? (
                <T context="verb, starts the goal">Start</T>
              ) : (
                <T context="verb">Save</T>
              )}
            </Button>
          </DialogFooter>
        </form>
      </WorkWindow>
    </Dialog>
  );
}
