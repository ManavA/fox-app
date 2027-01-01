import { timingOf } from "../motion";
import { useReducedMotion } from "./useReducedMotion";
import { useClientSettings } from "./useSettings";

export function useMotionTiming(kind: "move" | "fade") {
  const style = useClientSettings((settings) => settings.motion);
  return timingOf(kind, useReducedMotion() ? "off" : style);
}
