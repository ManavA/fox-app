import { useMotionTiming } from "./useMotionTiming";

/** Off in Appearance or Reduce Motion of the system. */
export function useReducedMotion(): boolean {
  return useMotionTiming("move").duration === 0;
}
