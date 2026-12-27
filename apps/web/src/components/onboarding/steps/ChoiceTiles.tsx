import { useId, type ReactNode } from "react";

import { cn } from "../../../lib/utils";

/** Drawn choices, one of which is on. The arrow keys move between them, as in any radio group. */
export function ChoiceTiles<Value extends string>({
  legend,
  options,
  value,
  onChange,
  className,
}: {
  readonly legend: string;
  readonly options: ReadonlyArray<{
    readonly value: Value;
    readonly label: string;
    readonly preview: ReactNode;
  }>;
  /** Null when the person has a mix that none of these options stands for. */
  readonly value: Value | null;
  readonly onChange: (value: Value) => void;
  /** The grid's columns. */
  readonly className: string;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0 not-first:mt-5">
      <legend className="mb-2 text-sm font-medium text-foreground">{legend}</legend>
      <div className={cn("grid gap-2", className)}>
        {options.map((option) => (
          <label
            key={option.value}
            className="relative flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl border border-border/70 bg-card/50 p-1.5 transition-colors hover:bg-accent/20 has-checked:border-transparent has-checked:ring-2 has-checked:ring-primary has-checked:ring-inset has-focus-visible:outline-2 has-focus-visible:-outline-offset-6 has-focus-visible:outline-foreground/60"
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            {option.preview}
            <span className="truncate pb-0.5 text-center text-xs font-medium text-muted-foreground [:checked~&]:text-foreground">
              {option.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
