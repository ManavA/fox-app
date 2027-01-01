import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useSampleOffered } from "../../state/sample";
import { AppPageWindow } from "../AppPageWindow";
import { Badge } from "../ui/badge";
import { useBotHosts } from "../bots/useBots";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { useClientSettings } from "../../hooks/useSettings";
import { useMemoryOffered } from "../../state/memory";
import { searchableSettingPlace } from "../settings/settingsSearch";
import { useAvailableSettingsSearchItems } from "../settings/useAvailableSettingsSearchItems";
import { FEATURE_GROUPS, FEATURES, type Feature, type Here, missingFor } from "./features";
import { useSampleTour } from "./useSampleTour";
import { useWalkthroughActions } from "./useWalkthrough";
import { isFeatureNew, showFeature, useWalkthrough } from "./walkthroughStore";

const PICTURES = import.meta.glob<string>("./pictures/*.webp", {
  query: "?url",
  import: "default",
  eager: true,
});
const pictureOf = (id: string, mode: "light" | "dark") => PICTURES[`./pictures/${id}-${mode}.webp`];

export default function WalkthroughPage() {
  const gt = useGT();
  const m = useMessages();
  const environmentId = usePrimaryEnvironmentId();
  const isSampleOffered = useSampleOffered(environmentId);
  const walkthrough = useWalkthrough();
  const here: Here = {
    hasSample: environmentId !== null && isSampleOffered,
    hasMemory: useMemoryOffered(environmentId),
    hasBots: useBotHosts().length > 0,
    hasTabs: useClientSettings((settings) => settings.windowLayout === "tabs"),
    settings: new Set(useAvailableSettingsSearchItems().map(({ id }) => id)),
  };
  const { start } = useSampleTour();
  const { open } = useWalkthroughActions();
  const [opening, setOpening] = useState<string | null>(null);
  const run = (id: string, action: () => Promise<unknown>) => {
    setOpening(id);
    void action().finally(() => setOpening(null));
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a person who comes back to the list by any way has left the feature
  useEffect(() => showFeature(null), []);
  const doneCount = FEATURES.filter(({ id }) => walkthrough.done.includes(id)).length;
  return (
    <AppPageWindow windowId="walkthrough" title={gt`See what else Fox can do`}>
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="min-w-60 flex-1 text-sm text-pretty text-muted-foreground">
              <T>
                Look at these in any order, and come back when you like. Each takes about half a
                minute. The recorded examples send nothing anywhere.
              </T>{" "}
              {doneCount === 0 ? null : (
                <span className="tabular-nums">
                  {gt`${{ done: doneCount }} of ${{ total: FEATURES.length }} seen.`}
                </span>
              )}
            </p>
            {environmentId !== null && isSampleOffered ? (
              <Button
                size="sm"
                variant="outline"
                disabled={opening !== null}
                onClick={() => run("short", () => start(environmentId))}
              >
                <T>Show the short walkthrough</T>
              </Button>
            ) : null}
          </div>
          {FEATURE_GROUPS.map(({ title, features }) => (
            <section key={m(title)} className="space-y-4">
              <h2 className="text-sm font-medium">{m(title)}</h2>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-x-6 gap-y-8">
                {features.map((feature) => (
                  <FeatureItem
                    key={feature.id}
                    feature={feature}
                    isDone={walkthrough.done.includes(feature.id)}
                    isNew={isFeatureNew(walkthrough, feature)}
                    missing={missingFor(feature, here)}
                    isOpening={opening === feature.id}
                    disabled={opening !== null}
                    onShow={() => run(feature.id, () => open(feature))}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </AppPageWindow>
  );
}

function FeatureItem({
  feature,
  isDone,
  isNew,
  missing,
  isOpening,
  disabled,
  onShow,
}: {
  readonly feature: Feature;
  readonly isDone: boolean;
  readonly isNew: boolean;
  readonly missing: ReturnType<typeof missingFor>;
  readonly isOpening: boolean;
  readonly disabled: boolean;
  readonly onShow: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const title = m(feature.title);
  return (
    <li data-feature={feature.id} className="flex min-w-0 flex-col gap-2">
      {(["light", "dark"] as const).map((mode) => (
        <img
          key={mode}
          src={pictureOf(feature.id, mode)}
          alt=""
          loading="lazy"
          width={480}
          height={300}
          className={
            mode === "light"
              ? "aspect-[8/5] w-full rounded-lg bg-muted object-cover object-top dark:hidden"
              : "hidden aspect-[8/5] w-full rounded-lg bg-muted object-cover object-top dark:block"
          }
        />
      ))}
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <span className="min-w-0">{title}</span>
        {isDone ? (
          <CheckIcon role="img" aria-label={gt`Seen`} className="size-4 text-success-foreground" />
        ) : isNew ? (
          <Badge size="sm" variant="secondary">
            <T context="label on a feature that came with the last update">New</T>
          </Badge>
        ) : null}
      </h3>
      <p className="text-sm text-pretty text-muted-foreground">{m(feature.text)}</p>
      {feature.needs === undefined ? null : (
        <p className="text-xs text-pretty text-muted-foreground">{m(feature.needs)}</p>
      )}
      {missing === null ? null : (
        <p className="text-sm text-pretty text-muted-foreground">
          {missing === "tabs" ? (
            <T>This needs tabs, which are off.</T>
          ) : (
            <T>To see this, open Fox on your computer.</T>
          )}
        </p>
      )}
      <div className="-ms-2 mt-auto flex flex-wrap items-center gap-1">
        {missing === null ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            aria-label={gt`Show me: ${{ title }}`}
            onClick={onShow}
          >
            {isOpening ? <Spinner className="size-3.5" /> : null}
            <T context="button, shows a feature in the app">Show me</T>
          </Button>
        ) : missing === "tabs" ? (
          <Button
            size="sm"
            variant="ghost"
            render={<Link {...searchableSettingPlace("window-layout")} />}
          >
            <T>Open the setting</T>
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost-muted"
          aria-label={gt`Read more: ${{ title }}`}
          render={<Link to="/help" search={{ page: feature.help }} />}
        >
          <T>Read more</T>
        </Button>
      </div>
    </li>
  );
}
