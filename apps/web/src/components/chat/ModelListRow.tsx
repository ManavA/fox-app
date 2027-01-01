import { withoutFreeInName } from "@t3tools/shared/model";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { memo } from "react";
import { CheckIcon, StarIcon } from "lucide-react";
import { getDisplayModelName } from "./providerIconUtils";
import { ComboboxItem } from "../ui/combobox";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Kbd } from "../ui/kbd";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { modelPickerModelKey } from "./modelPickerKeys";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const ModelListRow = memo(function ModelListRow(props: {
  index: number;
  slug: string;
  name: string;
  compact?: boolean;
  /** The strip above the list already names the provider of every row. */
  hideProvider?: boolean;
  section?: string | undefined;
  contextSize?: string | undefined;
  multiselect?: boolean;
  onAccept?: (() => void) | undefined;
  subProvider?: string | undefined;
  /** Off under a heading that already names the sub-provider. */
  showSubProvider: boolean;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  providerDisplayName: string;
  providerAccentColor?: string | undefined;
  vendor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  isFavorite: boolean;
  /** In Favorites every row is starred, so the star shows only on hover. */
  favoriteStarOnHover?: boolean;
  isSelected: boolean;
  /** Marks this instance apart from another of the same provider. */
  showInstanceBadge: boolean;
  providerBadgeText?: string | undefined;
  showNewBadge?: boolean;
  isFree?: boolean;
  unavailable?: boolean;
  notice?: string | undefined;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
}) {
  const gt = useGT();
  const model = {
    slug: props.slug,
    name: props.isFree ? withoutFreeInName(props.name) : props.name,
    subProvider: props.subProvider,
  };

  const row = (
    <ComboboxItem
      hideIndicator
      selectedFill={false}
      index={props.index}
      value={modelPickerModelKey(props.instanceId, props.slug)}
      disabled={Boolean(props.disabledReason)}
      onDoubleClick={props.onAccept}
      title={
        props.compact
          ? [getDisplayModelName(model), props.notice, props.contextSize]
              .filter(Boolean)
              .join(" · ")
          : undefined
      }
      className={cn(
        "group relative w-full !min-w-0 max-w-full cursor-pointer",
        props.disabledReason &&
          "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
      )}
    >
      {/* The logo names the provider; only a sub-provider needs a second line. */}
      {props.hideProvider ? null : (
        <ProviderInstanceIcon
          driverKind={props.driverKind}
          displayName={props.providerDisplayName}
          accentColor={props.providerAccentColor}
          vendor={props.vendor}
          acpRegistryAgentId={props.acpRegistryAgentId}
          acpRegistryIconUrl={props.acpRegistryIconUrl}
          showBadge={props.showInstanceBadge}
          badgeText={props.providerBadgeText}
          className="h-4"
          size="compact"
          iconClassName="size-4"
          indicatorBackground="var(--popover)"
        />
      )}
      <div
        className={cn(
          "min-w-0 flex-1 text-left",
          props.compact && "flex items-baseline gap-2 overflow-hidden",
        )}
      >
        <div
          className={cn("flex min-w-0 items-center gap-2", props.compact && "max-w-3/4 shrink-0")}
        >
          <div
            className={cn(
              "min-w-0 text-sm font-normal leading-snug",
              props.compact ? "truncate" : "line-clamp-2 wrap-break-word",
            )}
            // Names the row in full on hover only when it is cut off.
            onPointerEnter={(event) => {
              const name = event.currentTarget;
              if (!props.compact)
                name.title =
                  name.scrollHeight > name.clientHeight ? getDisplayModelName(model) : "";
            }}
          >
            {getDisplayModelName(model)}
            {/* The logo is decorative, so name the provider for screen readers. */}
            <span className="sr-only">
              , {props.providerDisplayName}
              {props.subProvider && !props.showSubProvider ? `, ${props.subProvider}` : null}
            </span>
          </div>
          {props.multiselect ? (
            <span
              aria-hidden="true"
              className={cn(
                "flex size-3.5 shrink-0 items-center justify-center rounded-sm border border-border",
                props.isSelected && "border-primary bg-primary text-primary-foreground",
              )}
            >
              {props.isSelected ? <CheckIcon className="size-3" /> : null}
            </span>
          ) : props.isSelected && !props.compact ? (
            <CheckIcon className="size-3.5 shrink-0 text-update-foreground" aria-hidden="true" />
          ) : null}
          {props.showNewBadge ? (
            <span
              className="shrink-0 rounded border border-update/35 bg-update/15 px-0.5 py-px text-3xs font-bold uppercase leading-none tracking-wide text-update-foreground"
              aria-label={gt`New model`}
            >
              {gt({ context: "badge on a newly added model" })`New`}
            </span>
          ) : null}
          {props.isFree ? (
            <Badge variant="outline" size="sm" className="shrink-0">
              {gt({ context: "a model that costs nothing" })`Free`}
            </Badge>
          ) : null}
          {props.unavailable ? (
            <Badge variant="outline" size="sm">
              <T context="badge on a model that cannot be selected">Unavailable</T>
            </Badge>
          ) : null}
        </div>
        {props.showSubProvider && props.subProvider && (!props.compact || !props.notice) ? (
          <div dir="auto" className="truncate text-xs leading-snug text-muted-foreground">
            {props.subProvider}
          </div>
        ) : null}
        {props.notice ? (
          <div
            className={cn(
              "text-xs font-normal leading-snug text-muted-foreground",
              props.compact ? "min-w-0 flex-1 truncate" : "mt-1 wrap-break-word",
            )}
            dir={textDirection(props.notice)}
          >
            {props.notice}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {props.compact && props.contextSize ? (
          <span
            className="text-xs tabular-nums text-muted-foreground"
            aria-label={gt`${{ size: props.contextSize }} context`}
          >
            {props.contextSize}
          </span>
        ) : null}
        {props.compact && !props.multiselect ? (
          <span className="flex w-3.5 shrink-0 justify-center">
            {props.isSelected ? (
              <CheckIcon className="size-3.5 text-update-foreground" aria-hidden="true" />
            ) : null}
          </span>
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              onClick={(event) => {
                event.stopPropagation();
                props.onToggleFavorite(props.instanceId, props.slug);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") event.stopPropagation();
              }}
              disabled={Boolean(props.disabledReason)}
              aria-label={props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
            >
              <StarIcon
                className={cn(
                  "size-3.5 sm:size-3",
                  props.isFavorite && "fill-current text-update-foreground",
                  (!props.isFavorite || props.favoriteStarOnHover) &&
                    "opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100",
                )}
              />
            </Button>
          }
          label={props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
          align="center"
        />
        {props.jumpLabel ? <Kbd>{props.jumpLabel}</Kbd> : null}
      </div>
    </ComboboxItem>
  );

  const describedRow = props.disabledReason ? (
    <SharedTooltipTrigger
      render={row}
      label={props.disabledReason}
      side="left"
      align="center"
      disabled={false}
    />
  ) : (
    row
  );
  return props.section ? (
    <div>
      <div className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
        {props.section}
      </div>
      {describedRow}
    </div>
  ) : (
    describedRow
  );
});
