import { lazy, Suspense, useEffect } from "react";

import { useClientSettings, useClientSettingsHydrated } from "../../hooks/useSettings";
import { useTour } from "./tourStore";
import { noteBeta, THIS_BETA, useWalkthrough } from "./walkthroughStore";

const LazyTour = lazy(() => import("./TourCard").then((module) => ({ default: module.OpenTour })));
const LazyFeature = lazy(() =>
  import("./FeatureCard").then((module) => ({ default: module.OpenFeature })),
);

export function TourHost() {
  const isOpen = useTour()?.isOpen === true;
  const isFeatureShown = useWalkthrough().shown !== null;
  const isHydrated = useClientSettingsHydrated();
  const setupDone = useClientSettings((settings) => settings.onboardingCompletedAt !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes down once which beta runs, so that an update can mark what is new
  useEffect(() => {
    if (isHydrated) noteBeta(THIS_BETA, setupDone);
  }, [isHydrated, setupDone]);
  if (!isOpen && !isFeatureShown) return null;
  return <Suspense fallback={null}>{isFeatureShown ? <LazyFeature /> : <LazyTour />}</Suspense>;
}
