import type { FoxMapResult } from "@t3tools/contracts/fox";
import { part, plural, useGT } from "gt-react";
import { useState } from "react";

import { useFoxPanelStore } from "../../foxPanelStore";
import { filesystemEnvironment } from "../../state/filesystem";
import { Button } from "../ui/button";
import { FoxCheckoutMark } from "./FoxCheckoutMark";
import { FoxLocation } from "./FoxLocation";
import type { FoxMapModel } from "./FoxMapView";
import { FoxSection } from "./FoxSection";
import { foxTarget, type FoxWorkspace } from "./foxWorkspace";
import { useFoxQuery } from "./useFoxQuery";

const SYMBOLS = 8;
const CALLS = 6;

export function FoxModuleDetails({
  map,
  model,
  workspace,
}: {
  readonly map: FoxMapResult;
  readonly model: FoxMapModel;
  readonly workspace: FoxWorkspace;
}) {
  const gt = useGT();
  const { selected, changes, calls, looks, select, openThread } = model;
  const { id, files, symbols } = selected;
  const marks = changes.get(id) ?? [];
  return (
    <section aria-label={gt`Details of ${{ module: id }}`} className="flex min-w-0 flex-col gap-3">
      <div>
        <h2 dir="ltr" className="text-start font-medium wrap-anywhere">
          {id}
        </h2>
        <p className="text-xs text-muted-foreground">
          {gt`${plural(
            { count: files },
            { one: part`${{ count: files }} file`, other: part`${{ count: files }} files` },
          )}, ${plural(
            { symbols },
            { one: part`${{ symbols }} symbol`, other: part`${{ symbols }} symbols` },
          )}`}
        </p>
      </div>
      {marks.length > 0 ? (
        <FoxSection title={gt`Changed in`}>
          <ul className="flex w-full flex-col gap-1.5">
            {marks.map(({ checkout, files: changed }) => (
              <li key={checkout.name} className="flex flex-wrap items-center gap-1.5 text-xs">
                <FoxCheckoutMark look={looks.get(checkout.name)!} onOpenThread={openThread} />
                {gt`${plural(
                  { count: changed },
                  {
                    one: part`changes ${{ count: changed }} file here`,
                    other: part`changes ${{ count: changed }} files here`,
                  },
                )}`}
              </li>
            ))}
          </ul>
        </FoxSection>
      ) : null}
      <KeySymbols map={map} module={selected} workspace={workspace} />
      <CallRows
        title={gt`Calls`}
        rows={calls.calls}
        none={gt`It calls no other module.`}
        select={select}
      />
      <CallRows
        title={gt`Called by`}
        rows={calls.calledBy}
        none={gt`No other module calls it.`}
        select={select}
      />
    </section>
  );
}

function KeySymbols({
  map,
  module,
  workspace,
}: {
  readonly map: FoxMapResult;
  readonly module: FoxMapModel["selected"];
  readonly workspace: FoxWorkspace;
}) {
  const gt = useGT();
  const { threadRef } = workspace;
  const inModule = (symbol: FoxMapResult["symbols"][number]) => symbol.module === module.id;
  const listed = map.symbols.filter(inModule);
  const unlisted = listed.length === 0 && module.symbols > 0;
  // Fox lists the main symbols of the whole project, so a less central module needs its own answer.
  const focused = useFoxQuery(workspace, (fresh) => {
    if (!unlisted) return null;
    const { environmentId, input } = foxTarget(workspace, fresh);
    return filesystemEnvironment.foxMap({ environmentId, input: { ...input, focus: module.id } });
  });
  const symbols = (unlisted ? (focused.data?.symbols.filter(inModule) ?? []) : listed).slice(
    0,
    SYMBOLS,
  );
  return (
    <FoxSection title={gt`Key symbols`}>
      {symbols.length > 0 ? (
        <>
          <p className="text-xs">{gt`Select a symbol to see its callers.`}</p>
          <ul className="flex w-full flex-col gap-1.5">
            {symbols.map((symbol) => (
              <li key={symbol.handle} className="flex flex-col items-start">
                <button
                  type="button"
                  dir="ltr"
                  className="cursor-pointer rounded-sm text-start font-medium text-foreground underline decoration-dotted underline-offset-2 wrap-anywhere hover:decoration-solid focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() =>
                    useFoxPanelStore
                      .getState()
                      .select(threadRef, { view: "code", symbol: symbol.name, relation: "callers" })
                  }
                >
                  {symbol.name}
                </button>
                <FoxLocation threadRef={threadRef} {...symbol} />
              </li>
            ))}
          </ul>
          {module.symbols > symbols.length ? (
            <p className="text-xs">
              {gt`${{ shown: symbols.length }} of ${{ count: module.symbols }} symbols, the most important first. Use Code to look up the others.`}
            </p>
          ) : null}
        </>
      ) : module.symbols === 0 ? (
        <p>{gt`It defines no symbols.`}</p>
      ) : focused.isPending ? (
        <p role="status">{gt`Loading symbols…`}</p>
      ) : (
        <p>{gt`Fox lists only the most important symbols of a project, and none of them is in this module. Use Code to look one up.`}</p>
      )}
    </FoxSection>
  );
}

function CallRows({
  title,
  rows,
  none,
  select,
}: {
  readonly title: string;
  readonly rows: FoxMapModel["calls"]["calls"];
  readonly none: string;
  readonly select: (id: string) => void;
}) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, CALLS);
  return (
    <FoxSection title={title}>
      {rows.length === 0 ? <p>{none}</p> : null}
      {rows.length > 0 ? (
        <ul className="flex w-full flex-col gap-1">
          {shown.map(({ id, calls, guessed }) => (
            <li key={id} className="flex flex-wrap items-baseline gap-x-2">
              <button
                type="button"
                dir="ltr"
                className="cursor-pointer rounded-sm text-start text-foreground underline decoration-dotted underline-offset-2 wrap-anywhere hover:decoration-solid focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => select(id)}
              >
                {id}
              </button>
              <span className="text-xs">
                {guessed > 0
                  ? gt`${plural(
                      { count: calls },
                      {
                        one: part`${{ count: calls }} call, ${{ guessed }} guessed`,
                        other: part`${{ count: calls }} calls, ${{ guessed }} guessed`,
                      },
                    )}`
                  : gt`${plural(
                      { count: calls },
                      {
                        one: part`${{ count: calls }} call`,
                        other: part`${{ count: calls }} calls`,
                      },
                    )}`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {rows.length > CALLS ? (
        <Button type="button" size="xs" variant="outline" onClick={() => setAll(!all)}>
          {all ? gt`Show fewer` : gt`Show all ${{ count: rows.length }}`}
        </Button>
      ) : null}
    </FoxSection>
  );
}
