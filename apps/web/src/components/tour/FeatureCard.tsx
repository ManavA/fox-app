import { useLocation } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useRef } from "react";

import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useVisibleThreadShells } from "../../state/entities";
import { readRaceChooser } from "../chat/raceChooser";
import { useEnvironmentQuery } from "../../state/query";
import { memoryList } from "../../state/memory";
import { type Feature, featureOf, SEND } from "./features";
import { type CardAction, GuideFrame, useSeen } from "./GuideFrame";
import { useTour } from "./tourStore";
import { chatFor, useWalkthroughActions } from "./useWalkthrough";
import { type Shown, useShown } from "./walkthroughStore";

/** The control to mark. The parts of the sample plan are looked for in that plan alone. */
const selectorOf = ({ place }: Feature["steps"][number], { planId }: Shown) => {
  if (place.kind === "setting") return `[id="${place.id}"]`;
  if (place.kind !== "plan") return place.anchor;
  if (planId === null || place.anchor === undefined) return undefined;
  const plan = `[data-plan-id="${CSS.escape(planId)}"]`;
  return place.anchor
    .split(", ")
    .flatMap((anchor) => [`${plan}${anchor}`, `${plan} ${anchor}`])
    .join(", ");
};

/** One feature at its real place, step by step. */
function FeatureCard({ shown, feature }: { readonly shown: Shown; readonly feature: Feature }) {
  const gt = useGT();
  const m = useMessages();
  const card = useRef<HTMLElement>(null);
  const { next, back, leave, goTo, openDraft, changePrices } = useWalkthroughActions();
  const route = useThreadRouteTarget();
  const pathname = useLocation({ select: (location) => location.pathname });
  const tourChat = useTour()?.chat;
  const threads = useVisibleThreadShells();
  const step = feature.steps[shown.step] ?? feature.steps[0];
  const { place } = step;
  const mustAsk = place.kind === "answer" && chatFor(threads, shown, place, tourChat) === undefined;
  const seen = useSeen(mustAsk ? SEND : selectorOf(step, shown), card);
  const isLast = shown.step === feature.steps.length - 1;
  const { environmentId } = shown;
  const notes = useEnvironmentQuery(
    step.withoutNotes !== undefined && environmentId !== null
      ? memoryList({ environmentId, input: {} })
      : null,
  );
  const lacksNotes =
    step.withoutNotes !== undefined && notes.data === null && notes.failure !== null;
  const actions: ReadonlyArray<CardAction> = mustAsk
    ? route?.kind === "draft"
      ? []
      : [{ label: gt`Open the chat`, run: () => openDraft(shown, "fix") }]
    : step.action === "race" && readRaceChooser() !== null
      ? [{ label: gt`Choose agents`, run: () => readRaceChooser()?.() }]
      : step.action === "change-prices" && shown.planId !== null
        ? [{ label: gt`Change the prices`, run: () => changePrices(shown) }]
        : [];
  const isLost =
    seen !== null &&
    seen.target === null &&
    selectorOf(step, shown) !== undefined &&
    !(lacksNotes && place.kind === "page" && pathname.startsWith(place.to));
  const text =
    lacksNotes && step.withoutNotes !== undefined
      ? step.withoutNotes
      : ((seen?.mark ? step.instead?.[seen.mark] : seen && step.otherwise) ?? step.text);
  return (
    <GuideFrame
      card={card}
      seen={seen}
      label={gt`Walkthrough`}
      count={
        feature.steps.length === 1 ? null : { number: shown.step + 1, total: feature.steps.length }
      }
      title={m(feature.title)}
      text={
        mustAsk
          ? gt`Press the arrow to send this message. A recorded run answers, marked "Example", and it costs nothing.`
          : m(text)
      }
      actions={[
        ...actions,
        ...(isLost && !mustAsk
          ? [{ label: gt`Show the place again`, run: () => goTo(shown, place) }]
          : []),
      ]}
      back={
        shown.step === 0
          ? null
          : {
              label: gt({ context: "button, returns to the previous step" })`Back`,
              run: () => back(shown),
            }
      }
      next={
        mustAsk
          ? null
          : {
              label: isLast
                ? gt({ context: "button, ends a walk through one feature" })`Done`
                : gt({ context: "button, goes to the next step of a tour" })`Next`,
              run: () => next(shown),
              isMain: actions.length === 0 && !isLost,
            }
      }
      leave={{
        label: gt({ context: "button, leaves the whole walkthrough" })`Skip`,
        run: leave,
      }}
    />
  );
}

export function OpenFeature() {
  const shown = useShown();
  const pathname = useLocation({ select: (location) => location.pathname });
  const feature = shown === null ? undefined : featureOf(shown.id);
  if (shown === null || feature === undefined || /^\/(?:welcome|walkthrough)/u.test(pathname)) {
    return null;
  }
  return <FeatureCard key={`${shown.id}:${shown.step}`} shown={shown} feature={feature} />;
}
