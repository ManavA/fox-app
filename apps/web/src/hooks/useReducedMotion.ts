import { useMediaQuery } from "./useMediaQuery";
import { useClientSettings } from "./useSettings";

/** Off in Appearance or Reduce Motion of the system. */
export function useReducedMotion(): boolean {
  const off = useClientSettings((settings) => settings.motion === "off");
  return useMediaQuery("(prefers-reduced-motion: reduce)") || off;
}
