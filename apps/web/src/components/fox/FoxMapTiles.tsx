import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { FOX_MAP_MARK_HEIGHT, foxMapLayout } from "@t3tools/client-runtime/state/foxMap";
import type { FoxMapResult } from "@t3tools/contracts/fox";
import { part, plural, useGT } from "gt-react";
import { useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { Button } from "../ui/button";
import type { FoxMapModel } from "./FoxMapView";
import { FoxCheckoutMark } from "./FoxCheckoutMark";

/** Room for a module's name and the line under it. */
const LABEL_HEIGHT = 44;

function mapHeight(modules: number, width: number) {
  const columns = Math.max(1, Math.floor(width / 140));
  return Math.min(width < 480 ? 384 : 512, Math.max(120, Math.ceil(modules / columns) * 88));
}

/** The modules as tiles: larger for more symbols, a stronger shade for more use. */
export function FoxMapTiles({
  map,
  model,
  onShowList,
}: {
  readonly map: FoxMapResult;
  readonly model: FoxMapModel;
  readonly onShowList: () => void;
}) {
  const gt = useGT();
  const [width, setWidth] = useState(0);
  const [measure] = useState(() => (element: HTMLDivElement | null) => {
    if (element === null) return;
    setWidth(element.clientWidth);
    return observeResize(element, () => setWidth(element.clientWidth));
  });
  const { selected, changes, calls, looks, select, openThread } = model;
  const height = mapHeight(map.modules.length, width);
  const { tiles, hidden } = foxMapLayout({
    modules: map.modules,
    changed: new Map([...changes].map(([id, rows]) => [id, rows.length])),
    keep: new Set([selected.id, ...changes.keys()]),
    width,
    height,
  });
  const mostUsed = map.modules[0]?.rank || 1;
  const outgoing = new Map(calls.calls.map((row) => [row.id, row]));
  const incoming = new Map(calls.calledBy.map((row) => [row.id, row]));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        {gt`The most important module comes first. A larger tile has more symbols, and a stronger shade means more use. Select a tile to see its calls; the arrow keys move between tiles.`}
      </p>
      {calls.calls.length + calls.calledBy.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {gt`A thick border marks the modules that call ${{ module: selected.id }} or are called by it. The border is dashed when Fox only guessed the calls.`}
        </p>
      ) : null}
      <ToggleGroup
        ref={measure}
        aria-label={gt`Modules, the most important first`}
        className="relative w-full overflow-hidden"
        style={{ height }}
        value={[selected.id]}
        onValueChange={([value]) => {
          if (value !== undefined) select(value);
        }}
      >
        {tiles.map(({ module, ...box }) => {
          const { id } = module;
          const marks = changes.get(id) ?? [];
          const room = Math.floor((box.height - LABEL_HEIGHT) / FOX_MAP_MARK_HEIGHT);
          const shown = marks.length <= room ? marks : marks.slice(0, Math.max(0, room - 1));
          const callsOut = outgoing.get(id);
          const callsIn = incoming.get(id);
          const linked = callsOut ?? callsIn;
          const proven = [callsOut, callsIn].some((row) => row && row.calls > row.guessed);
          const shade = Math.round(4 + 20 * Math.sqrt(module.rank / mostUsed));
          return (
            <div
              key={id}
              className="absolute p-px"
              style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
            >
              <Toggle
                value={id}
                className="flex size-full cursor-pointer flex-col items-start overflow-hidden rounded-md border border-border px-1.5 py-1 text-start text-xs text-foreground hover:border-foreground/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-linked:border-2 data-[linked=guessed]:border-dashed data-linked:border-foreground/60 data-pressed:border-2 data-pressed:border-solid data-pressed:border-foreground"
                style={{
                  backgroundColor: `color-mix(in srgb, var(--foreground) ${shade}%, var(--background))`,
                }}
                {...(linked ? { "data-linked": proven ? "proven" : "guessed" } : {})}
              >
                <span dir="ltr" className="w-full truncate font-medium">
                  {id}
                </span>
                <span className="w-full truncate">
                  {callsOut
                    ? gt({
                        context: "how often the selected module calls this one; keep it very short",
                      })`called ${{ count: callsOut.calls }}×`
                    : callsIn
                      ? gt({
                          context:
                            "how often this module calls the selected one; keep it very short",
                        })`calls it ${{ count: callsIn.calls }}×`
                      : gt`${plural(
                          { count: module.symbols },
                          {
                            one: part`${{ count: module.symbols }} symbol`,
                            other: part`${{ count: module.symbols }} symbols`,
                          },
                        )}`}
                </span>
                {linked && !proven ? (
                  <span className="sr-only">
                    {gt({ context: "calls that are not proven" })`guessed`}
                  </span>
                ) : null}
              </Toggle>
              {marks.length > 0 && room > 0 ? (
                <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex flex-col items-start gap-0.5 *:pointer-events-auto">
                  {shown.map(({ checkout }) => (
                    <FoxCheckoutMark
                      key={checkout.name}
                      look={looks.get(checkout.name)!}
                      onOpenThread={openThread}
                    />
                  ))}
                  {shown.length < marks.length ? (
                    <span className="max-w-full truncate rounded-sm border border-border bg-background px-1 text-xs">
                      {shown.length === 0
                        ? gt`${{ count: marks.length }} checkouts`
                        : gt`+${{ count: marks.length - shown.length }} more`}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </ToggleGroup>
      {hidden > 0 && width > 0 ? (
        <Button type="button" size="sm" variant="outline" onClick={onShowList}>
          {gt`${plural(
            { count: hidden },
            {
              one: part`List ${{ count: hidden }} more module`,
              other: part`List ${{ count: hidden }} more modules`,
            },
          )}`}
        </Button>
      ) : null}
    </div>
  );
}
