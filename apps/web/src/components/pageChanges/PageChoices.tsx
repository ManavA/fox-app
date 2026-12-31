import type { PageViewChange } from "@t3tools/contracts/pageChanges";
import { part, plural, useGT } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { type ComparedPage, isPhoneView } from "./pageViews";

export function usePageName() {
  const gt = useGT();
  return ({ title, path }: ComparedPage) => title ?? (path === "/" ? gt`Start page` : path);
}

function Switch<Value extends string>({
  label,
  value,
  choices,
  onShow,
}: {
  readonly label: string;
  readonly value: Value;
  readonly choices: ReadonlyArray<{
    readonly value: Value;
    readonly label: string;
    readonly view: PageViewChange | undefined;
  }>;
  readonly onShow: (view: PageViewChange) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      variant="ghost"
      size="segmented"
      aria-label={label}
      value={[value]}
      onValueChange={([next]) => {
        const view = choices.find((choice) => choice.value === next)?.view;
        if (view !== undefined) onShow(view);
      }}
    >
      {choices.map((choice) => (
        <ToggleGroupItem
          key={choice.value}
          value={choice.value}
          disabled={choice.view === undefined}
        >
          {choice.view?.state === "same" ? `${choice.label} · ${gt`No change`}` : choice.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function PageChoices({
  pages,
  page,
  view,
  onShow,
}: {
  readonly pages: ReadonlyArray<ComparedPage>;
  readonly page: ComparedPage;
  readonly view: PageViewChange;
  readonly onShow: (view: PageViewChange) => void;
}) {
  const gt = useGT();
  const nameOf = usePageName();
  const labelOf = (entry: ComparedPage) => {
    const result =
      entry.changes > 0
        ? gt`${plural(
            { count: entry.changes },
            {
              one: part`${{ count: entry.changes }} change`,
              other: part`${{ count: entry.changes }} changes`,
            },
          )}`
        : entry.views.some(({ state }) => state === "notCompared")
          ? gt`Could not compare`
          : entry.views.some(({ state }) => state === "unsteady")
            ? gt`Looks different on every load`
            : gt`No change`;
    return `${nameOf(entry)} · ${result}`;
  };
  const phone = isPhoneView(view);
  const at = (isPhone: boolean, scheme: PageViewChange["scheme"]) =>
    page.views.find((entry) => isPhoneView(entry) === isPhone && entry.scheme === scheme);
  return (
    <>
      <Select
        value={page.path}
        onValueChange={(path) => {
          const next = pages.find((entry) => entry.path === path);
          if (next === undefined) return;
          onShow(
            next.views.find(
              (entry) => entry.width === view.width && entry.scheme === view.scheme,
            ) ?? next.views[0]!,
          );
        }}
      >
        <SelectTrigger
          size="xs"
          className="w-auto max-w-full min-w-0"
          aria-label={gt({ context: "web page" })`Page`}
        >
          <span className="truncate">{labelOf(page)}</span>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {pages.map((entry) => (
            <SelectItem key={entry.path} value={entry.path} title={entry.path}>
              {labelOf(entry)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <Switch
        label={gt`Screen width`}
        value={phone ? "phone" : "desktop"}
        choices={[
          { value: "phone", label: gt`Phone`, view: at(true, view.scheme) },
          { value: "desktop", label: gt`Desktop`, view: at(false, view.scheme) },
        ]}
        onShow={onShow}
      />
      {pages.some((entry) => entry.views.some(({ scheme }) => scheme === "dark")) ? (
        <Switch
          label={gt`Color scheme`}
          value={view.scheme}
          choices={[
            {
              value: "light",
              label: gt({ context: "color scheme" })`Light`,
              view: at(phone, "light"),
            },
            {
              value: "dark",
              label: gt({ context: "color scheme" })`Dark`,
              view: at(phone, "dark"),
            },
          ]}
          onShow={onShow}
        />
      ) : null}
    </>
  );
}
