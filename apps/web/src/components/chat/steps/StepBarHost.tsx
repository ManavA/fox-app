import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { lazyPanel } from "../../../lib/lazyPanel";
import { useOpenSteps } from "./stepsStore";

const StepBar = lazyPanel(() => import("./StepBar"));

export function StepBarHost({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const open = useOpenSteps(threadRef);
  if (open === null || threadRef === null) return null;
  return <StepBar key={open.target.runId} threadRef={threadRef} open={open} />;
}
