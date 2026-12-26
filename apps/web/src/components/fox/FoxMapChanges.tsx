import type { FoxMapCheckout } from "@t3tools/client-runtime/state/foxMap";
import { part, plural, useGT } from "gt-react";
import { useState } from "react";

import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { FoxCheckoutMark } from "./FoxCheckoutMark";
import type { FoxMapModel } from "./FoxMapView";
import { FoxSection } from "./FoxSection";

const CHECKOUTS = 3;
const MODULES = 6;

/** Every checkout with work in it, and the modules that work changes. */
export function FoxMapChanges({
  checkouts,
  listed,
  model,
}: {
  readonly checkouts: ReadonlyArray<FoxMapCheckout>;
  /** The modules that are on the map. */
  readonly listed: ReadonlySet<string>;
  readonly model: FoxMapModel;
}) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const { looks, select, openThread } = model;
  return (
    <FoxSection title={gt`Changing now`}>
      {checkouts.length === 0 ? (
        <p>{gt`No checkout of this project has unfinished changes.`}</p>
      ) : (
        <ul className="flex w-full flex-col gap-2">
          {(all ? checkouts : checkouts.slice(0, CHECKOUTS)).map((checkout) => {
            const look = looks.get(checkout.name)!;
            const running = checkout.agents.filter(({ status }) => status === "running").length;
            const more = checkout.modules.length - MODULES;
            return (
              <li key={checkout.name} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <FoxCheckoutMark look={look} onOpenThread={openThread} />
                {look.thread ? (
                  <span
                    dir={textDirection(look.thread.title)}
                    className="text-foreground wrap-anywhere"
                  >
                    {look.thread.title}
                  </span>
                ) : null}
                {running > 0 ? (
                  <span className="text-xs">
                    {gt`${plural(
                      { count: running },
                      {
                        one: part`${{ count: running }} agent running`,
                        other: part`${{ count: running }} agents running`,
                      },
                    )}`}
                  </span>
                ) : null}
                {checkout.modules.slice(0, MODULES).map(({ id, files }) => (
                  <span key={id} className="inline-flex flex-wrap items-baseline gap-x-1 text-xs">
                    {listed.has(id) ? (
                      <button
                        type="button"
                        dir="ltr"
                        className="cursor-pointer rounded-sm text-start text-foreground underline decoration-dotted underline-offset-2 wrap-anywhere hover:decoration-solid focus-visible:outline-2 focus-visible:outline-ring"
                        onClick={() => select(id)}
                      >
                        {id}
                      </button>
                    ) : (
                      <span dir="ltr" className="wrap-anywhere">
                        {id}
                      </span>
                    )}
                    {gt`${plural(
                      { count: files },
                      {
                        one: part`${{ count: files }} file`,
                        other: part`${{ count: files }} files`,
                      },
                    )}`}
                  </span>
                ))}
                {more > 0 ? (
                  <span className="text-xs">
                    {gt`${plural(
                      { count: more },
                      {
                        one: part`and ${{ count: more }} more module`,
                        other: part`and ${{ count: more }} more modules`,
                      },
                    )}`}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {checkouts.length > CHECKOUTS ? (
        <Button type="button" size="xs" variant="outline" onClick={() => setAll(!all)}>
          {all ? gt`Show fewer` : gt`Show all ${{ count: checkouts.length }}`}
        </Button>
      ) : null}
    </FoxSection>
  );
}
