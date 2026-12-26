import { foxModuleCalls } from "@t3tools/client-runtime/state/foxMap";
import type { FoxMapResult } from "@t3tools/contracts/fox";
import { part, plural, useGT } from "gt-react";
import type { ReactNode } from "react";

import type { FoxMapModel } from "./FoxMapView";
import { FoxCheckoutMark } from "./FoxCheckoutMark";

const CALLED_MODULES = 3;

/** The map as text: every listed module in order, with the details of the selected one in place. */
export function FoxMapList({
  map,
  model,
  details,
}: {
  readonly map: FoxMapResult;
  readonly model: FoxMapModel;
  readonly details: ReactNode;
}) {
  const gt = useGT();
  const { selected, changes, looks, select, openThread } = model;
  return (
    <ol
      aria-label={gt`Modules, the most important first`}
      className="flex flex-col divide-y divide-border/60 text-sm"
    >
      {map.modules.map(({ id, symbols }, index) => {
        const { calls } = foxModuleCalls(map, id);
        const names = calls
          .slice(0, CALLED_MODULES)
          .map((row) => `${row.id} (${row.calls})`)
          .join(", ");
        const more = calls.length - CALLED_MODULES;
        const marks = changes.get(id) ?? [];
        const isSelected = id === selected.id;
        return (
          <li key={id} className="flex flex-col gap-1.5 py-1.5">
            <button
              type="button"
              aria-current={isSelected}
              className="grid cursor-pointer grid-cols-[1.75rem_minmax(0,1fr)_auto] items-baseline gap-x-1 rounded-md px-1 py-1 text-start hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=true]:bg-accent"
              onClick={() => select(id)}
            >
              <span className="text-xs text-muted-foreground tabular-nums">{index + 1}</span>
              <span dir="ltr" className="font-medium wrap-anywhere">
                {id}
              </span>
              <span className="text-xs text-muted-foreground">
                {gt`${plural(
                  { count: symbols },
                  {
                    one: part`${{ count: symbols }} symbol`,
                    other: part`${{ count: symbols }} symbols`,
                  },
                )}`}
              </span>
              {names === "" ? null : (
                <span className="col-span-2 col-start-2 text-xs text-muted-foreground wrap-anywhere">
                  {more > 0
                    ? gt`Calls ${{ modules: names }} and ${{ count: more }} more`
                    : gt`Calls ${{ modules: names }}`}
                </span>
              )}
            </button>
            {marks.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1 ps-9 text-xs text-muted-foreground">
                {gt({ context: "label before the checkouts that change a module" })`Changed in`}
                {marks.map(({ checkout }) => (
                  <FoxCheckoutMark
                    key={checkout.name}
                    look={looks.get(checkout.name)!}
                    onOpenThread={openThread}
                  />
                ))}
              </div>
            ) : null}
            {isSelected ? <div className="ps-3">{details}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}
