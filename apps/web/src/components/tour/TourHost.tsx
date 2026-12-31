import { lazy, Suspense } from "react";

import { useTour } from "./tourStore";

const LazyTour = lazy(() => import("./TourCard").then((module) => ({ default: module.OpenTour })));

export function TourHost() {
  const isOpen = useTour()?.isOpen === true;
  if (!isOpen) return null;
  return (
    <Suspense fallback={null}>
      <LazyTour />
    </Suspense>
  );
}
