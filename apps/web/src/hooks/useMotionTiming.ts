import { motionTiming } from "../motion";
import { useMediaQuery } from "./useMediaQuery";
import { useClientSettings } from "./useSettings";

export function useMotionTiming(kind: "move" | "fade") {
  useClientSettings((settings) => settings.motion);
  useMediaQuery("(prefers-reduced-motion: reduce)");
  return motionTiming(kind);
}
